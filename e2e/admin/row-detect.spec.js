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

test.describe.serial('editor: row detection from a rectangle (suggestions)', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('draw a rectangle, see suggested graves, keep one', async ({ page }) => {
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
    await page.getByRole('button', { name: 'Rivintunnistus', exact: true }).click();
    await canvas.scrollIntoViewIfNeeded();
    // Aim at the background picture itself. The banner moves the canvas, so measure again after the first click.
    const measureBg = () =>
      page.evaluate(() => {
        const els = [...document.querySelectorAll('[data-role="bg"]')];
        const area = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
        const r = els.sort((a, b) => area(b) - area(a))[0].getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      });
    const bg1 = await measureBg();
    await page.mouse.click(bg1.x + bg1.width * 0.03, bg1.y + bg1.height * 0.17);
    await expect(page.getByText('vastakkaista')).toBeVisible();
    const bg2 = await measureBg();
    await page.mouse.click(bg2.x + bg2.width * 0.97, bg2.y + bg2.height * 0.78);

    const banner = page.locator('.banner, [role="status"]').filter({ hasText: 'ehdotettua' });
    await expect(banner).toBeVisible();
    const suggestions = page.locator('svg.canvas .row-suggestion');
    await expect(suggestions.first()).toBeVisible();
    await page.screenshot({ path: 'test-results/row-detect-suggestions.png' });

    // Zoom the map, then check that every suggestion still lies on the picture (screen coordinates).
    const canvasBox = await canvas.boundingBox();
    await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(300);
    const zoomed = await page.evaluate(() => {
      const els = [...document.querySelectorAll('[data-role="bg"]')];
      const area = (el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height;
      const r = els.sort((a, b) => area(b) - area(a))[0].getBoundingClientRect();
      const polys = [...document.querySelectorAll('svg.canvas .row-suggestion')].map((p) =>
        p.getBoundingClientRect(),
      );
      return {
        bg: { x: r.x, y: r.y, w: r.width, h: r.height },
        outside: polys.filter(
          (q) =>
            q.left < r.left - 2 ||
            q.right > r.right + 2 ||
            q.top < r.top - 2 ||
            q.bottom > r.bottom + 2,
        ).length,
        count: polys.length,
      };
    });
    expect(zoomed.count).toBe(20);
    expect(zoomed.outside).toBe(0);

    const bg3 = await measureBg();
    await page.mouse.click(bg3.x + bg3.width * 0.2, bg3.y + bg3.height * 0.5);
    await expect(page.locator('svg.canvas .row-suggestion')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/row-detect-accepted.png' });
  });
});
