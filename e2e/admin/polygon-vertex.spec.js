import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe.serial('add vertex to polygon (edge-midpoint handles)', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('clicking an edge-midpoint handle inserts a new vertex into the polygon', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Draw a triangular section (3 vertices).
    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.7, 0.7],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.dblclick(at(0.7, 0.7).x, at(0.7, 0.7).y);
    await page.getByLabel('Osaston nimi (esim. II)').fill('IV');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id^="s-IV"]')).toHaveCount(1);

    // After creation the section is already selected; switch to select tool to confirm.
    await page.getByRole('button', { name: 'Valitse (V)' }).click();

    // There should be 3 vertex handles and 3 edge-midpoint handles.
    await expect(page.locator('.overlay .handle.edge-midpoint')).toHaveCount(3);
    await expect(
      page.locator('.overlay .handle:not(.edge-midpoint):not(.shape-curve-handle)'),
    ).toHaveCount(3);

    // Click the first edge-midpoint handle to insert a vertex.
    await page.locator('.overlay .handle.edge-midpoint').first().click({ force: true });

    // After insertion the polygon has 4 vertices, and 4 edge-midpoint handles.
    await expect(page.locator('.overlay .handle.edge-midpoint')).toHaveCount(4);
    await expect(
      page.locator('.overlay .handle:not(.edge-midpoint):not(.shape-curve-handle)'),
    ).toHaveCount(4);

    // The change is autosaved.
    await expect(page.locator('.statusbar')).toContainText('Tallennettu', { timeout: 10_000 });
  });
});
