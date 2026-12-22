import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe('move lock and edit lock', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('move lock is on by default: selection works, dragging does not move', async ({ page }) => {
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
      [0.8, 0.8],
      [0.2, 0.8],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    await page.mouse.click(at(0.2, 0.2).x, at(0.2, 0.2).y);
    await page.getByLabel('Osaston nimi (esim. II)').fill('L');
    await page.getByRole('button', { name: 'Lisää', exact: true }).click();
    await expect(page.locator('.layers [id^="s-L"]')).toHaveCount(1);

    await page.getByRole('button', { name: 'Valitse (V)' }).click();
    const section = page.locator('.layers [id^="s-L"]');
    const before = await section.getAttribute('points');
    await page.mouse.move(at(0.5, 0.5).x, at(0.5, 0.5).y);
    await page.mouse.down();
    await page.mouse.move(at(0.6, 0.6).x, at(0.6, 0.6).y, { steps: 5 });
    await page.mouse.up();
    expect(await section.getAttribute('points')).toBe(before);

    // Selection still works while the move lock is on.
    await expect(page.getByRole('complementary', { name: 'Valittu' })).toContainText('s-L');

    // A vertex handle still drags on press while the move lock is on.
    const handle = page.locator('.overlay [data-owner^="s-L"][data-index="2"]');
    const hb = await handle.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2 + 30, hb.y + hb.height / 2 + 30, { steps: 5 });
    await page.mouse.up();
    const afterHandle = await section.getAttribute('points');
    expect(afterHandle).not.toBe(before);

    // Turning the move lock off lets the whole section move.
    await page.getByRole('checkbox', { name: 'Siirtolukko' }).nth(1).uncheck();
    await page.mouse.move(at(0.5, 0.5).x, at(0.5, 0.5).y);
    await page.mouse.down();
    await page.mouse.move(at(0.6, 0.6).x, at(0.6, 0.6).y, { steps: 5 });
    await page.mouse.up();
    expect(await section.getAttribute('points')).not.toBe(afterHandle);
  });
});
