import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { seedPublishedMap, closeOwnerPool } from '../helpers/publicSetup.js';
import { loginAs } from '../helpers/auth.js';

/** Serious and critical axe violations fail the test; minor and moderate are reported only. */
const BLOCKING = ['serious', 'critical'];

/** @param {import('@playwright/test').Page} page */
async function blockingViolations(page) {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((violation) => BLOCKING.includes(violation.impact))
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target.join(' ')),
    }));
}

test.afterAll(async () => {
  await closeOwnerPool();
});

test.describe('accessibility (P11)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
  });

  test('public map page /m/ has no serious or critical axe violations', async ({ page }) => {
    await page.goto('/m/example/main');
    await expect(page.locator('#sigma-public')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('public search page /s/ has no serious or critical axe violations', async ({ page }) => {
    await page.goto('/s/example/main');
    await expect(page.locator('#sigma-public')).toBeVisible();
    expect(await blockingViolations(page)).toEqual([]);
  });

  test('admin editor has no serious or critical axe violations', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto('/admin/#/t/example/g/main/map');
    await expect(page.locator('#app')).not.toBeEmpty();
    expect(await blockingViolations(page)).toEqual([]);
  });
});
