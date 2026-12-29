import { expect, test } from '@playwright/test';
import { closeOwnerPool } from '../helpers/db.js';
import { addGrave } from '../helpers/graves.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

test.describe('staff: missing graves on import (P12d)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave({ code: 'Z.7.1', name: 'Pysyvä Pertti' });
    await addGrave({ code: 'Z.7.2', name: 'Poistuva Pirjo' });
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a full import warns about missing graves and commits only after each is decided', async ({
    page,
  }) => {
    await page.goto('/admin/#/t/example/g/main/import');
    await page.getByLabel('Tuontitapa ja tila').selectOption('full');
    await page.getByLabel('Lähdetiedostot').selectOption('single-file');
    await page.getByLabel('Tiedosto (CSV, enintään 5 Mt)').setInputFiles({
      name: 'rekisteri.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Nimi;Hauta;Vanha hauta;Poisto\nPysyvä Pertti;Z.7.1;;\n', 'utf8'),
    });
    await page.getByRole('button', { name: 'Esikatsele' }).click();
    await page.getByRole('button', { name: 'Tarkistusajo' }).click();

    await expect(
      page.getByRole('alert').filter({ hasText: 'hautaa puuttuu tiedostosta' }),
    ).toBeVisible();
    const commit = page.getByRole('button', { name: 'Vahvista tuonti' });
    await expect(commit).toBeDisabled();

    // Keep-all decides every missing grave; the list refreshes only when the server has answered.
    const saved = page.waitForResponse(
      (r) => r.url().includes('/missing/decisions') && r.request().method() === 'POST' && r.ok(),
    );
    await page.getByRole('button', { name: 'Säilytä kaikki' }).click();
    await saved;
    await expect(commit).toBeEnabled();
    await page
      .getByRole('row', { name: /Z\.7\.2/ })
      .getByLabel('Poista', { exact: true })
      .check();
    await expect(commit).toBeEnabled();
    await commit.click();

    await expect(page.getByText(/Tuonti vahvistettu/)).toBeVisible();
    await page.goto('/admin/#/t/example/g/main/graves');
    await expect(page.getByRole('row', { name: /Z\.7\.2/ })).toHaveCount(0);
    await expect(page.getByRole('row', { name: /Z\.7\.1/ })).toHaveCount(1);
  });
});
