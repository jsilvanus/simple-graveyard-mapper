import { expect, test } from '@playwright/test';
import { closeOwnerPool } from '../helpers/db.js';
import { addGrave } from '../helpers/graves.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

test.describe('staff: graves on the map (P9)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave({ code: 'A.1.1', name: 'Anna Testi', birth: '1931-04-12' });
    await addGrave({ code: 'A.9.1', name: 'Kaukana Hauta' });
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a grave shows on the map with the staff locate', async ({ page }) => {
    await page.goto('/admin/#/t/example/g/main/graves');
    const row = page.getByRole('row', { name: /A\.1\.1/ });
    await row.getByRole('button', { name: 'Näytä kartalla' }).click();
    await expect(page.locator('.sm-admin-map .sm-grave-estimated')).toHaveCount(1);
    await expect(page.locator('.sm-admin-map .sm-hl')).not.toHaveCount(0);
  });

  test('a grave off the map shows its reason as text', async ({ page }) => {
    await page.goto('/admin/#/t/example/g/main/graves');
    await page
      .getByRole('row', { name: /A\.9\.1/ })
      .getByRole('button', { name: 'Näytä kartalla' })
      .click();
    await expect(page.getByText('Rivi ei ole julkaistussa kartassa.')).toBeVisible();
  });

  test('the missing-lines section lists the grave whose line is not on the map', async ({
    page,
  }) => {
    await page.goto('/admin/#/t/example/g/main/graves');
    await page.getByRole('button', { name: 'Näytä puuttuvat rivit' }).click();
    await expect(
      page.getByRole('listitem').filter({ hasText: 'Osasto A, rivi 9: 1 hautaa' }),
    ).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'rivi 1:' })).toHaveCount(0);
  });
});
