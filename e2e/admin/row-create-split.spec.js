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

/** Draw the row over the picture; the caller sets the parts and presses "Lisää rivi". */
async function drawRow(page) {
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
}

test.describe('editor: split a row when it is created', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('parts in the create dialog split the row; one undo takes the whole creation back', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await drawRow(page);
    const parts = page.locator('.layers [data-kind="line"][data-section="A"]');
    const before = await parts.count();
    await page.getByLabel('Jaetaan osiin (kpl)', { exact: true }).fill('2');
    await page.getByRole('button', { name: 'Lisää rivi', exact: true }).click();

    // The split removes the drawn row and adds its two parts: two more than before.
    await expect(parts).toHaveCount(before + 2);
    await expect(page.getByRole('button', { name: 'Hautarivi', exact: true })).toBeVisible();

    await page.keyboard.press('Control+z');
    await expect(parts).toHaveCount(before);
    await page.keyboard.press('Control+y');
    await expect(parts).toHaveCount(before + 2);
  });

  test('a default of 1 part creates one row with its count, as before', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishFixture(page);
    await drawRow(page);
    const parts = page.locator('.layers [data-kind="line"][data-section="A"]');
    const before = await parts.count();
    await page.getByRole('button', { name: 'Lisää rivi', exact: true }).click();
    await expect(page.getByText(`Löytyi ${CELLS} haudan rajat`)).toBeVisible();
    await expect(parts).toHaveCount(before + 1);
  });
});
