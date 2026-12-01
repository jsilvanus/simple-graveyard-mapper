import { expect, test } from '@playwright/test';
import { addGrave } from '../helpers/graves.js';
import { closeOwnerPool, seedPublishedMap } from '../helpers/publicSetup.js';

test.describe('map link from an MCP search result (P12c)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave({ code: 'A.1.1', name: 'Anna Testi', birth: '1931-04-12', death: '1990-01-02' });
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('opening a map link with ?code= highlights that grave', async ({ page }) => {
    await page.goto('/m/example/main?code=A.1.1');
    await expect(page.locator('.sm-svg .sm-grave-estimated')).toHaveCount(1);
    await expect(page.locator('.sm-svg .sm-hl')).not.toHaveCount(0);
  });
});
