import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { ownerPool, prepareDatabase } from './test/integration/helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './test/integration/auth-harness.js';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const s = suffix();
const tenant = `bgcheck-${s}`;
const app = await startApp();
const owner = ownerPool();
const base = `${app.base}/api/admin/t/${tenant}/g/north`;
try {
  await prepareDatabase(owner);
  await makeTenant(app.pool, tenant, ['north']);
  const cookieHeader = await cookieFor(app.config, app.pool, { sub: `mapper-${s}`, groupRights: { [tenant]: ['view', 'map'] } });
  const [cookieName, ...rest] = cookieHeader.split('=');
  const cookieValue = rest.join('=');
  const headers = { cookie: cookieHeader, origin: app.base };

  async function upload(file) {
    const form = new FormData();
    form.append('file', new Blob([readFileSync(file)]), file);
    const res = await fetch(`${base}/tilesets`, { method: 'POST', headers, body: form });
    const body = await res.json();
    if (res.status !== 201) throw new Error(`upload ${file} ${res.status} ${JSON.stringify(body)}`);
    return body.tileset.id;
  }
  const old1 = await upload('/tmp/sigmatest/old1.sigma');
  const old2 = await upload('/tmp/sigmatest/old2.sigma');
  console.log('OLD_IDS', old1, old2);

  const seed = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="true" data-sort="0">
    <g id="bg" data-tileset="${old1}" data-name="Old one" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true" transform="translate(10 20) scale(0.5)"/>
    <g id="bg-2" data-tileset="${old2}" data-name="Old two" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true" transform="translate(300 0) scale(0.5)"/>
  </g>
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"/>
  <g data-layer="graves" data-visible-default="false" data-sort="3"/>
</svg>`;
  await owner.query(
    `INSERT INTO map_working_copies (graveyard_id, tenant_id, svg, lock_version, updated_by)
     SELECT g.id, t.id, $2, 1, 'seed' FROM graveyards g JOIN tenants t ON t.id = g.tenant_id
     WHERE t.slug = $1 AND g.slug = 'north'`,
    [tenant, seed],
  );

  const newId = await upload('/tmp/sigmatest/new.sigma');
  console.log('NEW_ID', newId);

  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });
  await page.context().addCookies([{ name: cookieName, value: cookieValue, domain: new URL(app.base).hostname, path: '/' }]);
  const editorUrl = `${app.base}/admin/#/t/${tenant}/g/north/map`;
  const bgState = () => page.evaluate(() =>
    [...document.querySelectorAll('[data-role="bg"]')].map((n) => ({ id: n.getAttribute('data-bg-id'), transform: n.getAttribute('transform') })));

  await page.goto(editorUrl, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const dbg = await page.evaluate(async (b) => {
    const got = await (await fetch(`${b}/map/working`, { credentials: 'include' })).json();
    return got.svg.slice(0, 900);
  }, base);
  console.log('GET_WORKING', dbg);
  const before = await bgState();
  console.log('BEFORE_RELOAD', JSON.stringify(before));

  // Place the new tileset through the same working-copy save the editor uses.
  const placed = await page.evaluate(async ({ base, newId, svgSeed }) => {
    const got = await (await fetch(`${base}/map/working`, { credentials: 'include' })).json();
    const svg = got.svg.replace(
      /(<g data-layer="background"[\s\S]*?)(\n\s*<\/g>)/,
      `$1\n    <g id="bg-3" data-tileset="${newId}" data-name="New test" data-dx="30" data-dy="40" data-scale="2" data-opacity="0.6" data-visible-default="true"/>$2`,
    );
    const put = await fetch(`${base}/map/working`, {
      method: 'PUT', credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ svg, lock_version: got.lock_version }),
    });
    return { status: put.status, body: (await put.text()).slice(0, 160) };
  }, { base, newId, svgSeed: seed });
  console.log('PLACE_SAVE', JSON.stringify(placed));

  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const dbg2 = await page.evaluate(async (b) => {
    const got = await (await fetch(`${b}/map/working`, { credentials: 'include' })).json();
    return got.svg.slice(0, 700);
  }, base);
  console.log('GET_WORKING_AFTER', dbg2);
  const after = await bgState();
  console.log('AFTER_RELOAD', JSON.stringify(after));
  await page.screenshot({ path: '/tmp/sigmatest/after-reload.png' });

  const stored = await owner.query(
    `SELECT svg FROM map_working_copies mw JOIN graveyards g ON g.id = mw.graveyard_id JOIN tenants t ON t.id = g.tenant_id WHERE t.slug = $1`,
    [tenant],
  );
  const svg = stored.rows[0]?.svg ?? '';
  console.log('STORED_BG_BG2_BG3', svg.match(/<g [^>]*id="(bg|bg-2|bg-3)"[^>]*\/?>/g));
  console.log('STORED_HAS_TRANSFORM', /transform=/.test(svg));
  // --- Refused save: the server answers 400 to the next working-copy PUT. ---
  await page.route('**/map/working', async (route) => {
    if (route.request().method() === 'PUT') {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'disallowed content: 1 issue(s)', details: { code: 'disallowed', violations: [{ kind: 'attribute', name: 'transform', element: 'g' }] } }),
      });
    } else await route.continue();
  });
  await page.getByRole('button', { name: /Draw a section area/ }).click();
  const box = await page.locator('canvas, svg').first().boundingBox();
  const cx = box.x + box.width * 0.55;
  const cy = box.y + box.height * 0.5;
  await page.mouse.click(cx, cy);
  await page.mouse.click(cx + 120, cy);
  await page.mouse.click(cx + 120, cy + 120);
  await page.mouse.dblclick(cx, cy + 120);
  await page.waitForTimeout(4000);
  const statusText = await page.evaluate(() => document.body.innerText.split('\n').filter((l) => /Saving|saved|Save|Tallennus|fail|epäon/i.test(l)).join(' | '));
  console.log('STATUS_TEXT', statusText);
  await page.screenshot({ path: '/tmp/sigmatest/refused-save.png' });
  await page.waitForTimeout(4000);
  const statusLater = await page.evaluate(() => document.body.innerText.split('\n').filter((l) => /Saving|saved|Save|fail/i.test(l)).join(' | '));
  console.log('STATUS_LATER', statusLater);
  console.log('ERRORS', errors.slice(0, 8));
  await browser.close();
} finally {
  await app.close();
  await owner.end();
}
