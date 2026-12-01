import { expect, test } from '@playwright/test';
import { closeOwnerPool } from '../helpers/db.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

test.describe('public map page', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('shows the published map with its name and section list', async ({ page }) => {
    await page.goto('/m/example/main');
    await expect(page.locator('h1')).toHaveText('Test graveyard');
    await expect(page.locator('.sm-svg')).toBeVisible();
    await expect(page.locator('.sm-svg [data-kind="section"]')).not.toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Osasto', exact: true })).toContainText('A');
    // Graves never reach the public page.
    await expect(page.locator('.sm-svg [data-kind="grave"]')).toHaveCount(0);
    await expect(page.locator('.sm-svg [data-grave]')).toHaveCount(0);
  });

  test('zoom in and out changes the view box', async ({ page }) => {
    await page.goto('/m/example/main');
    const viewBox = () => page.locator('.sm-svg').getAttribute('viewBox');
    await expect(page.locator('.sm-svg')).toBeVisible();
    const before = await viewBox();

    await page.getByRole('button', { name: 'Lähennä' }).click();
    const zoomed = await viewBox();
    expect(Number(zoomed.split(' ')[2])).toBeLessThan(Number(before.split(' ')[2]));

    await page.getByRole('button', { name: 'Loitonna' }).click();
    await page.getByRole('button', { name: 'Sovita näkymään' }).click();
    expect(await viewBox()).toBe(before);
  });

  test('a layer toggle hides and shows its shapes', async ({ page }) => {
    await page.goto('/m/example/main');
    const lines = page.locator('.sm-svg [data-kind="line"]');
    await expect(lines).not.toHaveCount(0);

    await page.getByLabel('Rivit').uncheck();
    await expect(lines).toHaveCount(0);

    await page.getByLabel('Rivit').check();
    await expect(lines).not.toHaveCount(0);
  });

  test('picking a section from the list highlights it', async ({ page }) => {
    await page.goto('/m/example/main');
    await expect(page.locator('.sm-svg')).toBeVisible();
    await page.getByRole('combobox', { name: 'Osasto', exact: true }).selectOption('A');
    await expect(page.locator('.sm-svg .sm-hl').first()).toBeAttached();
    await expect(page.getByRole('status')).toContainText('Osasto A');
  });

  test('a deep link highlights the line and not the other lines', async ({ page }) => {
    await page.goto('/m/example/main?section=A&line=1');
    await expect(page.locator('.sm-svg .sm-hl[data-line="1"]')).toHaveCount(2);
    await expect(page.locator('.sm-svg .sm-hl[data-line="2"]')).toHaveCount(0);
    await expect(page.getByRole('status')).toContainText('Osasto A, rivi 1');
  });

  test('a graveyard without a publish says so', async ({ page }) => {
    await page.goto('/m/example/empty');
    await expect(page.getByRole('status')).toHaveText('Karttaa ei ole vielä julkaistu.');
  });
});
