import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe.serial('admin editor', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('draw a section, undo and redo, autosave, publish, and see it in the versions list', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    const canvas = page.locator('svg.canvas');
    await expect(canvas).toBeVisible();

    await page.getByRole('button', { name: 'Piirrä osasto (S)' }).click();
    const box = await canvas.boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    for (const [fx, fy] of [
      [0.35, 0.35],
      [0.65, 0.35],
      [0.65, 0.65],
    ]) {
      await page.mouse.click(at(fx, fy).x, at(fx, fy).y);
    }
    // Clicking the first point closes the section and opens the label form.
    await page.mouse.click(at(0.35, 0.35).x, at(0.35, 0.35).y);
    await page.getByLabel('Osaston nimi (esim. II)').fill('II');
    await page.getByRole('button', { name: 'Lisää' }).click();

    await expect(page.locator('.layers [id^="s-II"]')).toHaveCount(1);

    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await expect(page.locator('.layers [id^="s-II"]')).toHaveCount(0);
    await page.keyboard.press('Control+Shift+z');
    await expect(page.locator('.layers [id^="s-II"]')).toHaveCount(1);

    await expect(page.locator('.statusbar')).toContainText('Tallennettu', { timeout: 10_000 });

    await page.getByRole('button', { name: 'Julkaise' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Julkaise' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Versio julkaistu' })).toBeVisible();

    await page.goto('/admin/#/t/example/g/main/versions');
    await expect(page.getByText(/Versio 1 ·/).first()).toBeVisible();

    await page.goto(MAP);
    await expect(page.locator('.layers [id^="s-II"]')).toHaveCount(1);
  });
});
