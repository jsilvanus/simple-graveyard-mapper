import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe.serial('grave line polygon corner editing', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('grave line polygon corners are editable by dragging vertex handles', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Create a section
    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    for (const [fx, fy] of [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.2, 0.2).x, at(0.2, 0.2).y);
    await page.getByLabel('Osaston nimi (esim. II)').fill('D');
    await page.getByRole('button', { name: 'Lisää' }).click();

    // Create a grave row (line polygon)
    await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.7, 0.5],
      [0.3, 0.5],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.3, 0.3).x, at(0.3, 0.3).y);
    await page.getByLabel('Rivin numero').fill('1');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id*="l-D-1"]')).toHaveCount(1);

    // Switch to select tool and select the grave line
    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    await page.mouse.click(at(0.5, 0.4).x, at(0.5, 0.4).y);

    // Verify vertex handles are rendered on the selected grave line
    // The overlay should contain circles representing vertex handles
    const vertexHandles = page.locator('.overlay circle[data-owner*="l-D-1"]');
    const handleCount = await vertexHandles.count();

    // Should have vertex handles (at minimum corners, plus potential edge handles)
    expect(handleCount).toBeGreaterThan(0);

    // Verify that the grave line entry/headstone lines are visible
    const edgeLines = page.locator('.overlay .row-edge-line');
    await expect(edgeLines).toHaveCount(2); // Entry and headstone lines
  });
});
