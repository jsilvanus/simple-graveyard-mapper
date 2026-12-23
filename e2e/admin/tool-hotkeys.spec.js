import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const MAP = '/admin/#/t/example/g/main/map';

test.describe('tool hot keys on the toolbar', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('buttons show and announce their key; W selects the wand and V returns to select', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();

    const wand = page.locator('button[data-tool="wand"]');
    await expect(wand).toHaveAttribute('title', /\(W\)$/);
    await expect(page.locator('button[data-tool="select"]')).toHaveAttribute('title', /\(V\)$/);
    await expect(page.locator('button[data-tool="line"]')).toHaveAttribute('title', /\(G\)$/);
    await expect(page.locator('button[data-tool="section"]')).toHaveAttribute('title', /\(S\)$/);

    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await page.keyboard.press('w');
    await expect(wand).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('v');
    await expect(page.locator('button[data-tool="select"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
  test('S selects the section tool; Shift+S downloads a local draft', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await expect(page.locator('button[data-tool="section"]')).toHaveAttribute('title', /\(S\)$/);
    await expect(page.locator('button[data-tool="section"]')).toBeVisible();
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await page.keyboard.press('s');
    await expect(page.locator('button[data-tool="section"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('v');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.keyboard.press('Shift+S'),
    ]);
    expect(download.suggestedFilename()).toContain('local-draft');
    await expect(page.locator('button[data-tool="section"]')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  test('Ctrl+S opens the save-draft dialog, also from a field', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await page.locator('button[data-tool="select"]').focus();
    await page.keyboard.press('Control+s');
    await expect(page.getByRole('dialog').getByRole('heading').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
