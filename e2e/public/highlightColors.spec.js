/* global document */
import { expect, test } from '@playwright/test';
import { closeOwnerPool } from '../helpers/db.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';
import { loginAs } from '../helpers/auth.js';

const VAR = '--sm-hl-section';
const colourOf = (page) =>
  page.evaluate((name) => document.querySelector('svg.sm-svg').style.getPropertyValue(name), VAR);

test.describe('highlight colours: staff defaults and visitor choice', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('defaults saved on the Versions page reach the public map, and a visitor can override them', async ({
    page,
  }) => {
    // Staff save a new default for sections on the Versions page.
    await loginAs(page, 'dev-admin');
    await page.goto('/admin/#/t/example/g/main/versions');
    const admin = page.locator('.highlight-settings');
    await expect(admin).toBeVisible();
    await expect(admin.locator('input[type="color"]').first()).not.toHaveValue('', {
      timeout: 10_000,
    });
    await admin.locator('input[type="color"]').first().fill('#7b2cbf');
    await admin.getByRole('button', { name: 'Tallenna värit' }).click();
    await expect(admin.getByRole('status')).toHaveText('Värit tallennettu.');
    await admin.screenshot({ path: 'test-results/versions-defaults.png' });

    // The public map uses the saved default.
    await page.goto('/s/example/main');
    await expect(page.locator('svg.sm-svg')).toBeVisible();
    await expect.poll(() => colourOf(page)).toBe('#7b2cbf');

    // A visitor picks their own colour; it wins and survives a reload.
    await page.getByRole('button', { name: 'Väriasetukset' }).click();
    const panel = page.locator('.sm-colors');
    await expect(panel).toBeVisible();
    await panel.locator('input[type="color"]').first().fill('#009e73');
    await expect.poll(() => colourOf(page)).toBe('#009e73');
    await page.reload();
    await expect(page.locator('svg.sm-svg')).toBeVisible();
    await expect.poll(() => colourOf(page)).toBe('#009e73');

    // Reset returns to the staff default.
    await page.getByRole('button', { name: 'Väriasetukset' }).click();
    await page.locator('.sm-colors').getByRole('button', { name: 'Palauta oletusvärit' }).click();
    await expect.poll(() => colourOf(page)).toBe('#7b2cbf');
  });

  test('the gear panel at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/s/example/main');
    await expect(page.locator('svg.sm-svg')).toBeVisible();
    await page.getByRole('button', { name: 'Väriasetukset' }).click();
    await expect(page.locator('.sm-colors')).toBeVisible();
    await page.locator('.sm-colors').screenshot({ path: 'test-results/gear-panel-phone.png' });
  });
});
