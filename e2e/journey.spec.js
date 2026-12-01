/**
 * Full journey (P11): a platform admin sets up a parish, a tenant admin gets
 * access and imports a legacy map, the map is published, a grave register is
 * imported, and a visitor finds the grave on the public search page.
 *
 * Steps that need the editor's canvas (aligning the background, drawing a
 * line pair) are covered by e2e/admin/*.spec.js.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { loginAs } from './helpers/auth.js';
import { BASE_URL } from './helpers/env.js';
import { closeOwnerPool, ownerPool, resetDatabase, seedGraveyard } from './helpers/db.js';

const TENANT = 'journey';
const GRAVEYARD = 'main';
const LEGACY_SVG = readFileSync(
  new URL('../test/fixtures/svg/legacy-three-sections.svg', import.meta.url),
  'utf8',
);
const REGISTER_CSV = readFileSync(
  new URL('../test/fixtures/import/hauta-prime-sample.csv', import.meta.url),
  'utf8',
);
const MAP = `/api/admin/t/${TENANT}/g/${GRAVEYARD}`;
const WRITE = { Origin: BASE_URL };

test.describe('journey: parish set-up to public search (P11)', () => {
  test.beforeEach(async () => {
    await resetDatabase();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('set up, import, publish, search', async ({ page }) => {
    // 1. Platform admin creates the tenant (API).
    await loginAs(page, 'dev-platform');
    const tenant = await page.request.post('/api/admin/tenants', {
      headers: WRITE,
      data: { slug: TENANT, name: 'Journey parish' },
    });
    expect(tenant.status()).toBe(201);

    // 2. Operator step: the graveyard and the tenant admin's rights are created
    // the way the CLI does it (graveyard:create), because a platform admin
    // has no tenant rights of its own and so cannot create graveyards via API.
    await seedGraveyard({ tenant: TENANT, slug: GRAVEYARD, name: 'Journey graveyard' });
    await ownerPool().query(
      `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
       SELECT g.tenant_id, g.id, 'dev:dev-admin', ARRAY['view','map','import','graves','requests','admin']
         FROM graveyards g JOIN tenants t ON t.id = g.tenant_id
        WHERE t.slug = $1 AND g.slug = $2`,
      [TENANT, GRAVEYARD],
    );

    // 3. The tenant admin imports the legacy SVG and publishes it.
    await loginAs(page, 'dev-admin');
    const legacy = await page.request.post(`${MAP}/map/import-legacy`, {
      headers: WRITE,
      multipart: {
        file: { name: 'legacy.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(LEGACY_SVG) },
      },
    });
    expect(legacy.status()).toBe(200);
    const { report } = await legacy.json();
    expect(report.sections).toBe(3);

    const published = await page.request.post(`${MAP}/map/publish`, {
      headers: WRITE,
      data: { note: 'journey' },
    });
    expect(published.status()).toBe(201);

    // 4. The importer runs a dry run, then commits the register.
    const dryRun = await page.request.post(`${MAP}/imports`, {
      headers: WRITE,
      multipart: {
        file: { name: 'register.csv', mimeType: 'text/csv', buffer: Buffer.from(REGISTER_CSV) },
        adapter: 'hauta-prime',
        type: 'additive',
      },
    });
    expect(dryRun.status()).toBe(201);
    const { run } = await dryRun.json();
    expect(run.status).toBe('dry_run');

    const committed = await page.request.post(`${MAP}/imports/${run.id}/commit`, {
      headers: WRITE,
    });
    expect(committed.status()).toBe(200);
    expect((await committed.json()).committed.inserted).toBeGreaterThan(0);

    // 5. A visitor searches by name on the public search page and finds the grave.
    await page.goto(`/s/${TENANT}/${GRAVEYARD}`);
    await expect(page.locator('#sm-search-name')).toBeVisible();
    await page.locator('#sm-search-name').fill('Kuusisto');
    await page.getByRole('button', { name: 'Hae', exact: true }).click();
    await expect(page.locator('.sm-search-results button')).toContainText('Kuusisto');

    // 6. The public API gives the same answer, with no personal data beyond name and dates.
    const api = await page.request.get(
      `/api/public/${TENANT}/${GRAVEYARD}/graves/search?name=Kuusisto`,
    );
    expect(api.status()).toBe(200);
    const body = await api.json();
    expect(body.results.map((row) => row.name)).toEqual(
      expect.arrayContaining([expect.stringContaining('Kuusisto')]),
    );
    for (const row of body.results) {
      expect(Object.keys(row).sort()).toEqual(['birth', 'death', 'grave_code', 'name']);
    }

    // 7. A visitor asks for the grave to be hidden. Staff verify and accept it,
    // and the grave leaves the public search.
    const hide = await page.request.post(`/api/public/${TENANT}/${GRAVEYARD}/hide-requests`, {
      headers: WRITE,
      data: {
        grave_code: 'II.12.7.a',
        reason: 'Haluan poistaa nimen julkisesta hausta.',
        contact_email: 'omainen@example.org',
      },
    });
    expect(hide.status()).toBe(202);

    const inbox = await page.request.get(`${MAP}/hide-requests?status=open`, { headers: WRITE });
    expect(inbox.status()).toBe(200);
    const { requests } = await inbox.json();
    const request = requests.find((row) => row.grave_code === 'II.12.7.a');
    expect(request, 'the hide request is in the staff inbox').toBeTruthy();

    const accepted = await page.request.patch(`${MAP}/hide-requests/${request.id}`, {
      headers: WRITE,
      data: { decision: 'accept', verification: 'verified_by_phone' },
    });
    expect(accepted.status()).toBe(200);

    const after = await page.request.get(
      `/api/public/${TENANT}/${GRAVEYARD}/graves/search?name=Kuusisto`,
    );
    const hidden = await after.json();
    expect(hidden.results.map((row) => row.grave_code)).not.toContain('II.12.7.a');
  });
});
