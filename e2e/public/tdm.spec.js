import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { BASE_URL } from '../helpers/env.js';
import { closeOwnerPool } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

const NOTICE_TEXT = 'Oma hautatietojen ilmoitus: ei louhintaa.';
const CONTACT = 'rights@example.test';

/** Tenant settings are set as the dev admin, the way the admin settings page does. */
async function setNotice(page) {
  await loginAs(page, 'dev-admin');
  const response = await page.request.patch('/api/admin/t/example/settings', {
    headers: { origin: BASE_URL },
    data: {
      rights_holder_name: 'Example Rights Office',
      rights_holder_email: CONTACT,
      grave_data_notice: NOTICE_TEXT,
      grave_data_request: 'Pyydä lupaa {email}.',
    },
  });
  expect(response.status()).toBe(200);
}

test.describe('TDM reservation notice (P12)', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await setNotice(page);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('the public map page shows the notice with the contact as a mailto link', async ({
    page,
  }) => {
    await page.goto('/m/example/main');
    const notice = page.locator('.sm-tdm').first();
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(NOTICE_TEXT);
    await expect(notice.getByRole('link', { name: CONTACT })).toHaveAttribute(
      'href',
      `mailto:${CONTACT}`,
    );
  });

  test('the standalone search page shows the notice under the results', async ({ page }) => {
    await page.goto('/s/example/main');
    await page.getByRole('searchbox', { name: 'Nimi' }).fill('Anna');
    await page.getByRole('button', { name: 'Hae' }).click();
    await expect(page.locator('.sm-search-notice .sm-tdm')).toContainText(NOTICE_TEXT);
  });

  test('the staff graves list shows the same notice', async ({ page }) => {
    await page.goto('/admin/#/t/example/g/main/graves');
    await expect(page.locator('.graves-notice .sm-tdm')).toContainText(NOTICE_TEXT);
  });

  test('the notice on the public map page has no serious or critical axe violations', async ({
    page,
  }) => {
    await page.goto('/m/example/main');
    await expect(page.locator('.sm-tdm').first()).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    expect(blocking).toEqual([]);
  });
});
