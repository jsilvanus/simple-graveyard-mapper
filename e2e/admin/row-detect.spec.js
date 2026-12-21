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

  test('draw a row, enter the count, detect, undo keeps the row', async ({ page }) => {
    await loginAs(page, 'dev-admin');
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

    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    await canvas.scrollIntoViewIfNeeded();
    // The row is drawn over the picture itself, around the grave row in the image.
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

    // The popup has two save buttons; the count is needed before detection can run.
    await page.getByRole('textbox', { name: 'Osasto', exact: true }).fill('A');
    await page.getByLabel('Rivin numero').fill('90');
    const detect = page.getByRole('button', { name: 'Tallenna ja tunnista haudat', exact: true });
    await expect(detect).toBeDisabled();
    await page.getByLabel('Hautoja per rivi (valinnainen)').fill(String(CELLS));
    await expect(detect).toBeEnabled();
    await detect.click();

    await expect(page.getByText(`Löytyi ${CELLS} hautarajaa`)).toBeVisible();
    await expect(page.locator(`.layers [data-grave-count="${CELLS}"]`)).toHaveCount(1);

    // Undo removes the detected lines and keeps the row.
    await page.getByRole('button', { name: 'Peru tunnistus', exact: true }).click();
    await expect(page.getByText(`Löytyi ${CELLS} hautarajaa`)).toHaveCount(0);
    await expect(page.locator(`.layers [data-grave-count="${CELLS}"]`)).toHaveCount(1);
  });
});
