/* global process, console, Buffer, crypto, TextEncoder, URL, URLSearchParams */
// Captures screenshots of the demo tenant for the P14 report. Run after
// `npm run demo:seed -- --fresh` against a running demo server:
//   node scripts/demo-screenshots.mjs <output-dir>
// Output is not committed. Every name in the demo data is invented.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { demoGraves, demoMapSvg } from '../src/server/cli/demo-seed.js';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/demo-screenshots.mjs <output-dir>');
mkdirSync(out, { recursive: true });
const BASE = process.env.DEMO_BASE_URL ?? 'http://127.0.0.1:3100';
const ADMIN = `${BASE}/admin/#/t/example/g/main`;
const EXAMPLE = process.env.EXAMPLE_BASE_URL ?? 'http://127.0.0.1:8080';

const browser = await chromium.launch();
const context = await browser.newContext({
  locale: 'fi-FI',
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
});
let page = await context.newPage();
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`), fullPage: false });
const settle = () => page.waitForLoadState('networkidle').then(() => page.waitForTimeout(800));

// Public pages, no sign-in.
await page.goto(`${BASE}/m/example/main`);
await settle();
await shot('01-public-map');

await page.goto(`${BASE}/s/example/main`);
await settle();
const search = page.locator('#sm-search-name');
await search.waitFor({ timeout: 20000 });
await search.fill('Mallinen');
await page.waitForTimeout(900);
await shot('02-public-search');

await page.goto(`${BASE}/m/example/main?lang=en`);
await settle();
await shot('03-public-map-en');

await page.goto(`${BASE}/m/example/main?lang=sv`);
await settle();
await shot('04-public-map-sv');

// The example parish page with the embedded map (see examples/embed-site).
await page.goto(`${EXAMPLE}/index.html`);
await page.waitForTimeout(2500);
await shot('00-example-parish-page');

// Staff screens get a fresh context: the public ?lang= visits store the language per browser context.
await context.close();
const adminContext = await browser.newContext({
  locale: 'fi-FI',
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
});
page = await adminContext.newPage();
const context2 = adminContext;
const login = await context2.request.get(`${BASE}/auth/dev?user=dev-admin`, { maxRedirects: 0 });
if (login.status() !== 302) throw new Error(`dev login failed: ${login.status()}`);

await page.goto(`${ADMIN}/map`);
await settle();
await shot('05-admin-editor');

// Zoom to section: pick the first section in the editor and fit the view to it.
const zoomButton = page.locator('[data-zoom-section]').first();
if (await zoomButton.count()) {
  await zoomButton.click();
  await settle();
  await shot('05b-editor-zoom-to-section');
}

await page.goto(`${ADMIN}/import`);
await page.reload();
await settle();
await page
  .getByRole('button', { name: 'Esikatsele' })
  .waitFor({ timeout: 15000 })
  .catch(async (e) => {
    await shot('debug-import');
    throw e;
  });
// A register export that is missing about a third of the graves on the map.
const all = demoGraves(demoMapSvg().codes);
const kept = all.filter((_, i) => i % 3 !== 0);
const lines = ['Nimi;Hauta;Vanha hauta;Poisto'];
for (const grave of kept) {
  const code = `${grave.section}.${grave.line}.${grave.place}${grave.slot}`;
  lines.push(`${grave.name};${code};;`);
}
const csvPath = join(out, 'demo-register-export.csv');
writeFileSync(csvPath, `${lines.join('\n')}\n`, 'utf8');
const fileInput = page.locator('input[type="file"]').first();
await fileInput.setInputFiles(csvPath);
const modeSelect = page.locator('select').nth(1);
const fullValue = await modeSelect
  .locator('option')
  .filter({ hasText: 'Koko hautausmaa' })
  .getAttribute('value');
await modeSelect.selectOption(fullValue);
await page.getByRole('button', { name: 'Esikatsele' }).click();
await settle();
await page.getByRole('button', { name: 'Tarkistusajo' }).click();
await settle();
await shot('06-import-dry-run');

await page
  .getByText(/puuttu/i)
  .first()
  .scrollIntoViewIfNeeded()
  .catch(() => {});
await shot('07-import-missing-graves');

await page.goto(`${ADMIN}/denied`);
await settle();
await shot('08-deny-list');

await page.goto(`${ADMIN}/requests`);
await settle();
await shot('09-requests');

await page.goto(`${ADMIN}/tdm`);
await settle();
await shot('10-tdm-notice');

// MCP consent page: register a demo client, then open the consent screen.
const reg = await context2.request.post(`${BASE}/oauth/register`, {
  headers: { 'content-type': 'application/json' },
  data: {
    client_name: 'Demo MCP-asiakas',
    redirect_uris: ['http://127.0.0.1:9999/callback'],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code'],
    response_types: ['code'],
  },
});
const { client_id: clientId } = await reg.json();
const verifier = 'demo-verifier-0123456789abcdefghijklmnopqrstuvwxyz';
const challenge = Buffer.from(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
).toString('base64url');
const authz = new URL(`${BASE}/oauth/authorize`);
authz.search = new URLSearchParams({
  response_type: 'code',
  client_id: clientId,
  redirect_uri: 'http://127.0.0.1:9999/callback',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  resource: `${BASE}/mcp`,
  state: 'demo',
  scope: 'mcp',
}).toString();
await page.goto(authz.toString());
await settle();
await shot('11-mcp-consent');

await browser.close();
console.log(`Screenshots written to ${out}`);
