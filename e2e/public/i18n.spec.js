import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { seedPublishedMap, closeOwnerPool } from '../helpers/publicSetup.js';

/** Serious and critical axe violations fail the test. */
const BLOCKING = ['serious', 'critical'];

test.afterAll(async () => {
  await closeOwnerPool();
});

test.describe('languages (P12e)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
  });

  test('a Swedish browser gets the Swedish page, and the switch to English persists', async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: 'sv-FI' });
    const page = await context.newPage();
    await page.goto('/m/example/main');
    await expect(page.locator('html')).toHaveAttribute('lang', 'sv');

    const nav = page.getByRole('navigation', { name: 'Kieli · Språk · Language' });
    await nav.getByRole('link', { name: 'English' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await context.close();
  });

  for (const lang of ['fi', 'sv', 'en']) {
    test(`the public map has no serious or critical axe violations in ${lang}`, async ({
      page,
    }) => {
      await page.goto(`/m/example/main?lang=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page.locator('#sigma-public')).toHaveAttribute('data-ready', 'true');
      const results = await new AxeBuilder({ page }).analyze();
      const blocking = results.violations.filter((v) => BLOCKING.includes(v.impact));
      expect(blocking.map((v) => v.id)).toEqual([]);
    });
  }
});
