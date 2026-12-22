/* global document */
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';

const API = '/api/admin/t/example/g/main';
const MAP = '/admin/#/t/example/g/main/map';
const WRITE = { Origin: BASE_URL };
const FIXTURE_BG = '00000000-0000-4000-8000-000000000001';
const CELLS = 20;

/** A synthetic grave row: outer lines, dividers, and a small dark blob (a digit) in each cell. */
async function rowImage() {
  const cell = 46;
  const x0 = 40;
  const top = 60;
  const bottom = 220;
  const width = x0 * 2 + cell * CELLS;
  let shapes = `<rect x="${x0}" y="${top}" width="${cell * CELLS}" height="${bottom - top}" fill="none" stroke="black" stroke-width="3"/>`;
  for (let i = 1; i < CELLS; i++) {
    const x = x0 + i * cell;
    shapes += `<line x1="${x}" y1="${top}" x2="${x}" y2="${bottom}" stroke="black" stroke-width="3"/>`;
  }
  for (let i = 0; i < CELLS; i++) {
    const x = x0 + i * cell + cell / 2 - 4;
    shapes += `<rect x="${x}" y="${top + 60}" width="8" height="14" fill="black"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="300"><rect width="${width}" height="300" fill="white"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Publish the fixture map with the synthetic row picture as its background. */
async function publishFixture(page) {
  const upload = await page.request.post(`${API}/assets`, {
    headers: WRITE,
    multipart: {
      file: { name: 'row.png', mimeType: 'image/png', buffer: await rowImage() },
      kind: 'background',
    },
  });
  expect(upload.status()).toBe(201);
  const { asset } = await upload.json();
  const svg = fixtureMapSvg()
    .replace(`data-asset="${FIXTURE_BG}"`, `data-asset="${asset.id}"`)
    .replace('data-visible-default="false"', 'data-visible-default="true"')
    .replace('data-opacity="0.6"', 'data-opacity="1"')
    .replace('data-scale="1"', 'data-scale="0.2"');
  await publishMap(page.request, { svg, note: 'row detect e2e' });
}

/** Draw the row over the picture, enter the count and run "Save and detect graves". */
async function drawAndDetect(page) {
  await page.goto(MAP);
  const canvas = page.locator('svg.canvas');
  await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  const bg = await page.evaluate(() => {
    const els = [...document.querySelectorAll('[data-role="bg"]')];
    const area = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
    const r = els.sort((a, b) => area(b) - area(a))[0].getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const at = (fx, fy) => ({ x: bg.x + bg.width * fx, y: bg.y + bg.height * fy });
  const click = (fx, fy) => page.mouse.click(at(fx, fy).x, at(fx, fy).y);
  await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
  for (const [fx, fy] of [
    [0.05, 0.25],
    [0.95, 0.25],
    [0.95, 0.7],
    [0.05, 0.7],
  ]) {
    await click(fx, fy);
  }
  await click(0.05, 0.25);
  await page.getByRole('textbox', { name: 'Osasto', exact: true }).fill('A');
  await page.getByRole('textbox', { name: 'Rivin numero', exact: true }).fill('90');
  // One save button: a grave count makes the save also find the grave lines.
  await page.getByLabel('Hautoja per rivi (valinnainen)').fill(String(CELLS));
  await page.getByRole('button', { name: 'Lisää rivi', exact: true }).click();
  await expect(page.getByText(`Löytyi ${CELLS} haudan rajat`)).toBeVisible();
  await expect(page.locator(`.layers [data-grave-count="${CELLS}"]`)).toHaveCount(1);
}

const rowLocator = (page) => page.locator(`.layers [data-grave-count="${CELLS}"]`);
const widthsOf = (text) => text.split(',').map(Number);
/** Worst distance in px between a stored line and its synthetic divider, on a 900 px row. */
function maxLineError(widths) {
  // Widths are in the manual unit (mean 2.1), so normalise by the row total first.
  const total = widths.reduce((sum, w) => sum + w, 0);
  let cum = 0;
  let worst = 0;
  widths.slice(0, -1).forEach((w, i) => {
    cum += w;
    worst = Math.max(worst, Math.abs((cum / total) * 900 - (36 + 46 * i)));
  });
  return worst;
}

test.describe.serial('editor: save and detect graves from the row form', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('detect lines on each divider, undo keeps the row', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await drawAndDetect(page);

    // Each stored line sits on its synthetic divider (allow 2 px).
    const widths = widthsOf(await rowLocator(page).getAttribute('data-grave-widths'));
    expect(widths).toHaveLength(CELLS);
    expect(maxLineError(widths)).toBeLessThanOrEqual(2);

    // Undo removes the detected lines and keeps the row.
    await page.getByRole('button', { name: 'Peru tunnistus', exact: true }).click();
    await expect(page.getByText(`Löytyi ${CELLS} haudan rajat`)).toHaveCount(0);
    await expect(rowLocator(page)).toHaveCount(1);
    await expect(rowLocator(page)).not.toHaveAttribute('data-grave-widths', /./);
  });

  test('properties button counts and detects an existing row', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    // The properties panel is docked on desktop; on a phone it is collapsed.
    await page.setViewportSize({ width: 1280, height: 900 });
    await publishFixture(page);
    await drawAndDetect(page);
    await page.getByRole('button', { name: 'Peru tunnistus', exact: true }).click();
    await expect(page.getByText(`Löytyi ${CELLS} haudan rajat`)).toHaveCount(0);

    // Clear the count, then the button estimates it from the corners and finds the lines.
    const count = page.getByLabel('Hautapaikkoja riviin', { exact: true });
    await count.fill('');
    await count.blur();
    await page
      .getByRole('button', { name: 'Tunnista haudat automaattisesti', exact: true })
      .click();
    await expect(page.getByText(`Löytyi ${CELLS} haudan rajat`)).toBeVisible();
    await expect(count).toHaveValue(String(CELLS));
    const row = page.locator('.layers #l-A-90-single');
    expect(maxLineError(widthsOf(await row.getAttribute('data-grave-widths')))).toBeLessThanOrEqual(
      2,
    );
  });

  test('magic wand drag draws a rectangle and proposes the row corners', async ({ page }) => {
    // Desktop size: on the phone size the presence panel can cover the map's lower right,
    // and the drag would end on that panel instead of the canvas.
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    await page.waitForSelector('[data-role="bg"]');
    const bg = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[data-role="bg"]')];
      const area = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
      const r = els.sort((a, b) => area(b) - area(a))[0].getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    const at = (fx, fy) => ({ x: bg.x + bg.width * fx, y: bg.y + bg.height * fy });
    await page.getByRole('button', { name: 'Taikasauva', exact: true }).click();
    const a = at(0.05, 0.25);
    const b = at(0.95, 0.7);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    // Debug for CI: print the state the wand saw, so a failure can be compared with a local run.
    await page.waitForTimeout(1500);
    const debug = await page.evaluate(() => ({
      vw: globalThis.innerWidth,
      vh: globalThis.innerHeight,
      dpr: globalThis.devicePixelRatio,
      bgs: [...document.querySelectorAll('[data-role="bg"]')].map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height) };
      }),
      status: [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent),
      banner: [...document.querySelectorAll('[role="alert"], .banner')].map((el) => el.textContent),
    }));
    const png = (await page.screenshot()).toString('base64');
    console.log('WAND-DEBUG ' + JSON.stringify(debug));
    console.log('WAND-PNG ' + png);
    await expect(page.getByText('Rivi ehdotettu', { exact: false })).toBeVisible();
  });

  test('detected lines survive publish and reload', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await drawAndDetect(page);
    const before = widthsOf(await rowLocator(page).getAttribute('data-grave-widths'));
    expect(maxLineError(before)).toBeLessThanOrEqual(2);

    await page.getByRole('button', { name: 'Julkaise', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Julkaise' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Versio julkaistu' })).toBeVisible();
    await page.reload();
    await expect(rowLocator(page)).toHaveCount(1);
    expect(widthsOf(await rowLocator(page).getAttribute('data-grave-widths'))).toEqual(before);
  });
});
