import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe('double-click closes a polygon draft', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a double-click on an empty spot closes the section as a polygon', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    for (const [fx, fy] of [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.5, 0.8],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.dblclick(at(0.2, 0.5).x, at(0.2, 0.5).y);

    await expect(page.locator('.overlay polygon.draft')).toHaveCount(1);
    await expect(page.locator('.overlay polyline.draft')).toHaveCount(0);
    await expect(page.getByLabel('Osaston nimi (esim. II)')).toBeVisible();
  });
});
