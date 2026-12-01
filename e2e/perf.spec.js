import { expect, test } from '@playwright/test';
import { loginAs } from './helpers/auth.js';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from './helpers/db.js';
import { publishMap } from './helpers/maps.js';

/** Elements in the generated map. The budgets below are generous: they catch
 * regressions of an order of magnitude, not normal jitter on a CI runner. */
const ELEMENTS = 5000;
const RENDER_BUDGET_MS = 15_000;
const PAN_ZOOM_BUDGET_MS = 20_000;
const PAN_ZOOM_STEPS = 10;

/**
 * A map with ELEMENTS small areas on a 1000 x 1000 grid, all in the public
 * `areas` layer. Every element has a stable id, as the editor writes them.
 */
export function largeMapSvg(count = ELEMENTS) {
  const side = Math.ceil(Math.sqrt(count));
  const cell = 1000 / side;
  const shapes = [];
  for (let i = 0; i < count; i += 1) {
    const x = (i % side) * cell;
    const y = Math.floor(i / side) * cell;
    const pts = `${x},${y} ${x + cell * 0.8},${y} ${x + cell * 0.8},${y + cell * 0.8} ${x},${y + cell * 0.8}`;
    shapes.push(
      `<polygon id="a-${i}" data-kind="area" data-feature="00000000-0000-4000-8000-${String(i).padStart(12, '0')}" data-name="Area ${i}" points="${pts}"/>`,
    );
  }
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">',
    '  <g data-layer="areas" data-name="Areas" data-visible-default="true" data-sort="0">',
    ...shapes.map((shape) => `    ${shape}`),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

test.describe('performance with a large map (P11)', () => {
  test.beforeEach(async ({ page }) => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
    await loginAs(page, 'dev-admin');
    await publishMap(page.request, { svg: largeMapSvg(), note: 'perf fixture' });
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test(`a ${ELEMENTS}-element map renders within budget and pans and zooms`, async ({
    page,
  }, testInfo) => {
    const started = Date.now();
    await page.goto('/m/example/main');
    await expect(page.locator('.sm-svg [data-kind="area"]')).toHaveCount(ELEMENTS, {
      timeout: RENDER_BUDGET_MS,
    });
    const renderMs = Date.now() - started;
    testInfo.annotations.push({ type: 'render-ms', description: String(renderMs) });
    expect(renderMs).toBeLessThan(RENDER_BUDGET_MS);

    const box = await page.locator('.sm-svg').boundingBox();
    const panZoomStarted = Date.now();
    for (let step = 0; step < PAN_ZOOM_STEPS; step += 1) {
      if (step % 2 === 0) {
        await page.getByRole('button', { name: 'Lähennä' }).click();
      } else {
        await page.getByRole('button', { name: 'Loitonna' }).click();
      }
      // Pan: drag a short distance across the map.
      const startX = box.x + box.width / 2;
      const startY = box.y + box.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX - 40, startY - 20, { steps: 5 });
      await page.mouse.up();
    }
    const panZoomMs = Date.now() - panZoomStarted;
    testInfo.annotations.push({ type: 'pan-zoom-ms', description: String(panZoomMs) });
    expect(panZoomMs).toBeLessThan(PAN_ZOOM_BUDGET_MS);
  });
});
