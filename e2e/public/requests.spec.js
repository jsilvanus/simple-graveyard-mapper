import { expect, test } from '@playwright/test';
import { closeOwnerPool, ownerPool } from '../helpers/db.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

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

test.describe('owner requests from the public search', () => {
  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
    await addGrave('A.1.1', 'Anna Testi');
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('an owner asks for a grave to be hidden, and the request is stored with its contact data', async ({
    page,
  }) => {
    await page.goto('/s/example/main');
    await page.locator('#sm-search-name').fill('anna');
    await page.getByRole('button', { name: 'Hae', exact: true }).click();
    await page.locator('.sm-search-results button').first().click();

    await page.getByRole('button', { name: 'Pyydä piilottamaan hauta' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Perustelu', { exact: true }).fill('Perheen pyyntö');
    await dialog.getByLabel('Sähköpostiosoite', { exact: true }).fill('omistaja@example.org');
    await dialog.getByRole('button', { name: 'Lähetä', exact: true }).click();

    await expect(dialog).toContainText('Kiitos! Pyyntösi on vastaanotettu.');
    const { rows } = await ownerPool().query(
      "SELECT grave_code, status, contact_email FROM hide_requests WHERE grave_code = 'A.1.1'",
    );
    expect(rows).toEqual([
      { grave_code: 'A.1.1', status: 'open', contact_email: 'omistaja@example.org' },
    ]);
  });

  test('the general error report opens without a grave code', async ({ page }) => {
    await page.goto('/s/example/main');
    await page.getByRole('button', { name: 'Ilmoita virheestä kartassa' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Mitä on väärin?', { exact: true }).fill('Kartta ei näy kunnolla');
    await dialog.getByRole('button', { name: 'Lähetä', exact: true }).click();
    await expect(dialog).toContainText('Kiitos! Ilmoituksesi on vastaanotettu.');
  });

  test('an error report made after a tap on the map carries its location', async ({ page }) => {
    await page.goto('/s/example/main');
    await page.waitForSelector('#sigma-public[data-ready="true"]');
    await page.locator('#sigma-public svg').click({ position: { x: 60, y: 60 } });
    await page.getByRole('button', { name: 'Ilmoita virheestä kartassa' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Kohta kartalla');
    await dialog.getByLabel('Mitä on väärin?', { exact: true }).fill('Tämä kohta on väärin');
    await dialog.getByRole('button', { name: 'Lähetä', exact: true }).click();
    await expect(dialog).toContainText('Kiitos! Ilmoituksesi on vastaanotettu.');
    const { rows } = await ownerPool().query(
      "SELECT location FROM error_reports WHERE message = 'Tämä kohta on väärin'",
    );
    expect(rows).toHaveLength(1);
    expect(typeof rows[0].location.x).toBe('number');
    expect(typeof rows[0].location.y).toBe('number');
  });
});
