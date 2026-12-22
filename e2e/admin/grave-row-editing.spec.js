import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe.serial('grave row corner editing and entry/headstone line visibility', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('grave row entry and headstone lines are visible in the editor', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });

    // Create a section first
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
    await page.getByLabel('Osaston nimi (esim. II)').fill('A');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id^="s-A"]')).toHaveCount(1);

    // Create a grave row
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

    // Fill in row details
    await page.getByLabel('Rivin numero').fill('1');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id*="l-A-1"]')).toHaveCount(1);

    // Switch to select tool
    await page.getByRole('button', { name: 'Valitse (V)' }).click();

    // The entry and headstone lines should be visible (green and orange)
    const rowEdgeLines = page.locator('.overlay .row-edge-line');
    await expect(rowEdgeLines).toHaveCount(2); // Entry and headstone lines
  });

  test('grave row details remain editable after selecting a triangular row', async ({ page }) => {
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
    await page.getByLabel('Osaston nimi (esim. II)').fill('B');
    await page.getByRole('button', { name: 'Lisää' }).click();

    // Create a triangular grave row
    await page.getByRole('button', { name: 'Hautarivi', exact: true }).click();
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.5, 0.6],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.3, 0.3).x, at(0.3, 0.3).y);

    await page.getByLabel('Rivin numero').fill('1');
    await page.getByRole('button', { name: 'Lisää' }).click();
    await expect(page.locator('.layers [id*="l-B-1"]')).toHaveCount(1);

    // Switch to select tool and select the row.
    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    await page.mouse.click(at(0.5, 0.58).x, at(0.5, 0.58).y);

    const panel = page.getByRole('complementary', { name: 'Valittu' });
    await expect(panel).toContainText('l-B-1');
    await panel.getByLabel('Rivin numero').fill('2');
    await panel.getByLabel('Rivin numero').press('Tab');
  });
});
