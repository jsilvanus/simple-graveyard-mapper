import { expect, test } from '@playwright/test';
import { closeOwnerPool, ownerPool } from '../helpers/db.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';
import { loginAs } from '../helpers/auth.js';

const INBOX = '/admin/#/t/example/g/main/requests';

/** Inserts an active grave into example/main. */
async function addGrave(code, name) {
  const [section, line, place, slot] = code.split('.');
  await ownerPool().query(
    `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, slot, name, status)
     SELECT t.id, g.id, $1, $2, $3, $4, $5, $6, 'active'
       FROM tenants t JOIN graveyards g ON g.tenant_id = t.id
      WHERE t.slug = 'example' AND g.slug = 'main'`,
    [code, section, Number(line), Number(place), slot ?? null, name],
  );
}

test.describe('staff inbox for owner requests', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave('A.1.1', 'Anna Testi');
    const sent = await page.request.post('/api/public/example/main/hide-requests', {
      data: {
        grave_code: 'A.1.1',
        reason: 'Perheen pyyntö',
        contact_email: 'omistaja@example.org',
      },
    });
    expect(sent.status()).toBe(202);
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a verified request is accepted, and the grave vanishes from public search', async ({
    page,
  }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(INBOX);

    await page.getByRole('button', { name: /A\.1\.1/ }).click();
    await expect(page.getByRole('article')).toContainText('omistaja@example.org');

    await page.getByRole('button', { name: 'Näytä kartalla' }).click();
    await expect(page.locator('.req-map svg')).toBeVisible();

    await page.getByLabel('Vahvistus', { exact: true }).selectOption('verified_by_phone');
    await page.getByRole('button', { name: 'Hyväksy ja piilota hauta' }).click();
    await expect(page.getByText('Pyyntö on käsitelty.')).toBeVisible();

    await page.goto('/s/example/main');
    await page.locator('#sm-search-name').fill('anna');
    await page.getByRole('button', { name: 'Hae', exact: true }).click();
    await expect(page.locator('.sm-search-count')).toHaveText('Ei hakutuloksia.');
  });
});
