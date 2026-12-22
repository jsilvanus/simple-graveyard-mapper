import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { readZip } from '../../src/server/storage/zip.js';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';

const MAP = '/admin/#/t/example/g/main/map';

/** Counts elements by data-kind, for comparing the drawn map before and after export. */
function countKinds(svg) {
  const counts = {};
  for (const match of svg.matchAll(/data-kind="([a-z]+)"/g)) {
    counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  }
  return counts;
}

test.describe.serial('map export from the editor', () => {
  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('the export dialog shows a size, and Export downloads a .sigma with the drawn map', async ({
    page,
  }) => {
    // The fixture has a background that is not in storage, like staging after the S3 loss.
    await loginAs(page, 'dev-admin');
    await publishMap(page.context().request, { svg: fixtureMapSvg() });

    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await page.getByTitle('Export map as sigma file').click();

    const dialog = page.locator('dialog.export-dialog');
    await expect(dialog).toBeVisible();
    const preview = dialog.locator('.preview-value');
    await expect(preview).toHaveText(/\d.* (B|KB|MB|GB)$/, { timeout: 15_000 });

    const exportButton = dialog.locator('button.export-btn');
    await expect(exportButton).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);

    const archive = readZip(readFileSync(await download.path()), {
      maxEntries: 20,
      maxEntryBytes: 10 * 1024 * 1024,
      maxTotalBytes: 20 * 1024 * 1024,
    });
    expect(archive.has('map.svg')).toBe(true);
    const exported = countKinds(archive.get('map.svg').toString('utf8'));
    expect(exported).toEqual(countKinds(fixtureMapSvg()));
  });
});
