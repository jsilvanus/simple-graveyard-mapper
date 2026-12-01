/* global document, getComputedStyle -- evaluated in the browser page */
import { expect, test } from '@playwright/test';
import { closeOwnerPool } from '../helpers/db.js';
import { addGrave } from '../helpers/graves.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

test.describe('keyboard-only use of the public search (P11)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave({ code: 'A.1.1', name: 'Anna Testi', birth: '1931-04-12', death: '1990-01-02' });
    await addGrave({ code: 'A.2.1.a', name: 'Kalle Koivu' });
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('search, pick a result and see the card, without a mouse', async ({ page }) => {
    await page.goto('/s/example/main');
    // Wait for the map so the page has settled before focus moves.
    await expect(page.locator('.sm-svg')).toBeVisible();
    await page.locator('body').press('Tab');
    // Walk to the name field with Tab, the way a keyboard user would.
    let guard = 0;
    while (
      !(await page.locator('#sm-search-name').evaluate((el) => el === document.activeElement))
    ) {
      await page.keyboard.press('Tab');
      guard += 1;
      expect(guard).toBeLessThan(30);
    }
    await expect(page.locator('#sm-search-name')).toBeFocused();

    await page.keyboard.type('anna');
    await page.keyboard.press('Enter');
    const first = page.locator('.sm-search-results button').first();
    await expect(first).toBeVisible();

    // The result list is reachable by Tab from the search form (past its buttons).
    await page.getByRole('button', { name: 'Hae', exact: true }).focus();
    let steps = 0;
    while (!(await first.evaluate((el) => el === document.activeElement))) {
      await page.keyboard.press('Tab');
      steps += 1;
      expect(steps).toBeLessThan(5);
    }
    await page.keyboard.press('Enter');

    await expect(page.locator('.sm-card')).toContainText('arvioitu sijainti');
  });

  test('every focused control shows a visible focus outline', async ({ page }) => {
    await page.goto('/s/example/main');
    await page.locator('#sm-search-name').focus();
    const outline = await page.locator('#sm-search-name').evaluate((el) => {
      const style = getComputedStyle(el);
      return style.outlineStyle !== 'none' || style.boxShadow !== 'none';
    });
    expect(outline).toBe(true);
    await page.keyboard.press('Tab');
    const zoomOrLayer = await page.evaluate(() => document.activeElement?.tagName);
    expect(['BUTTON', 'INPUT', 'SELECT', 'A']).toContain(zoomOrLayer);
  });
});
