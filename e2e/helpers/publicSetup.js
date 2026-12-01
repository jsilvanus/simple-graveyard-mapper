import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from './db.js';
import { loginAs } from './auth.js';
import { fixtureMapSvg, publishMap } from './maps.js';

/**
 * Empties the database, seeds tenant "example" with graveyard "main" and
 * publishes the fixture map there as the dev admin. Call from beforeEach.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function seedPublishedMap(page) {
  await resetDatabase();
  await seedTenant();
  await seedGraveyard();
  await seedGraveyard({ slug: 'empty', name: 'Unpublished graveyard' });
  await loginAs(page, 'dev-admin');
  await publishMap(page.request, { svg: fixtureMapSvg(), note: 'e2e fixture' });
}

export { closeOwnerPool };
