import { expect, test } from '@playwright/test';
import { closeOwnerPool } from '../helpers/db.js';
import { addGrave } from '../helpers/graves.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

test.describe('public grave search', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave({ code: 'A.1.1', name: 'Anna Testi', birth: '1931-04-12', death: '1990-01-02' });
    await addGrave({ code: 'A.2.1.a', name: 'Kalle Koivu' });
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('searching by name without a date highlights the row and an estimated point', async ({
    page,
  }) => {
    await page.goto('/m/example/main');
    await expect(page.locator('#sm-search-name')).toHaveCount(0);
    await page.goto('/s/example/main');
    await expect(page.locator('#sm-search-name')).toBeVisible();

    await page.locator('#sm-search-name').fill('anna');
    await page.getByRole('button', { name: 'Hae', exact: true }).click();
    await expect(page.locator('.sm-search-results button')).toHaveCount(1);
    await page.locator('.sm-search-results button').first().click();

    await expect(page.locator('.sm-card')).toContainText('Tämä rivi, katso hauta 1');
    await expect(page.locator('.sm-card')).toContainText('arvioitu sijainti');
    await expect(page.locator('.sm-svg .sm-grave-estimated')).toHaveCount(1);
    await expect(page.locator('.sm-svg .sm-hl')).not.toHaveCount(0);
  });

  test('a death year narrows the result, and the search shows the year range', async ({ page }) => {
    await page.goto('/s/example/main');
    await page.locator('#sm-search-name').fill('Anna');
    await page.locator('#sm-search-death').fill('1991');
    await page.getByRole('button', { name: 'Hae', exact: true }).click();
    await expect(page.locator('.sm-search-count')).toHaveText('Ei hakutuloksia.');

    await page.locator('#sm-search-death').fill('1990');
    await page.getByRole('button', { name: 'Hae', exact: true }).click();
    await expect(page.locator('.sm-search-results button')).toContainText('1931-04-12');
  });

  test('a search in the public page does not expose the grave outside the map', async ({
    page,
  }) => {
    await page.goto('/m/example/main');
    await expect(page.locator('.sm-svg [data-kind="grave"]')).toHaveCount(0);
  });
});
