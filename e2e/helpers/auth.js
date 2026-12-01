import { expect } from '@playwright/test';

/**
 * Signs the browser context in as one of the fixed dev users (AUTH_MODE=dev,
 * see test/fixtures/auth/dev-users.json). The session cookie lands in the
 * context, so later page loads and page.request calls are signed in.
 *
 * @param {import('@playwright/test').Page} page
 * @param {'dev-admin' | 'dev-viewer' | 'dev-platform'} userId
 */
export async function loginAs(page, userId) {
  const response = await page.context().request.get(`/auth/dev?user=${userId}`, {
    maxRedirects: 0,
  });
  expect(response.status()).toBe(302);
}
