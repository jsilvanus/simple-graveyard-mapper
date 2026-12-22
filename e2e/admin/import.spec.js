import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';

const MAP = '/admin/#/t/example/g/main/map';

/** Counts elements by data-kind, to compare the drawn map before and after import. */
function countKinds(svg) {
  const counts = {};
  for (const match of svg.matchAll(/data-kind="([a-z]+)"/g)) {
    counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  }
  return counts;
}

test.describe.serial('map import from the editor', () => {
  /** @type {string} */
  let sigmaPath;

  test.beforeAll(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('a .sigma exported from the map imports after confirmation', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await publishMap(page.context().request, { svg: fixtureMapSvg() });

    // Export through the dialog, so the file under test is the app's own output.
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();
    await page.getByTitle('Export map as sigma file').click();
    const exportDialog = page.locator('dialog.export-dialog');
    await expect(exportDialog.locator('.preview-value')).toHaveText(/\d.* (B|KB|MB|GB)$/, {
      timeout: 15_000,
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.locator('button.export-btn').click(),
    ]);
    sigmaPath = path.join(mkdtempSync(path.join(tmpdir(), 'sigma-import-')), 'map.sigma');
    writeFileSync(sigmaPath, readFileSync(await download.path()));
    await page.keyboard.press('Escape');
    await expect(exportDialog).toBeHidden();

    // Import it, confirming the replace warning.
    await page.getByTitle('Import map from sigma file').click();
    const importDialog = page.locator('dialog.import-dialog');
    await expect(importDialog).toBeVisible();
    await importDialog.locator('input[type="file"]').setInputFiles(sigmaPath);

    // The editor reloads after a successful import, which can drop a pending
    // waitForResponse, so record the responses and check the saved map instead.
    const importResponses = [];
    page.on('response', (r) => {
      if (r.url().includes('/g/main/import') && r.request().method() === 'POST') {
        importResponses.push(r.status());
      }
    });
    let confirmText = '';
    page.once('dialog', (confirm) => {
      confirmText = confirm.message();
      confirm.accept();
    });
    await importDialog.locator('button.btn-primary').click();

    await expect.poll(() => importResponses.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(confirmText.length).toBeGreaterThan(0);
    expect(importResponses).toEqual([200]);

    const working = await page.context().request.get('/api/admin/t/example/g/main/map/working', {
      headers: { Origin: BASE_URL },
    });
    expect(working.status()).toBe(200);
    expect(countKinds((await working.json()).svg)).toEqual(countKinds(fixtureMapSvg()));
  });

  test('cancelling the replace warning sends no import request', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();

    await page.getByTitle('Import map from sigma file').click();
    const importDialog = page.locator('dialog.import-dialog');
    await importDialog.locator('input[type="file"]').setInputFiles(sigmaPath);

    const importRequests = [];
    page.on('request', (r) => {
      if (r.url().includes('/g/main/import')) importRequests.push(r.url());
    });
    page.once('dialog', (confirm) => confirm.dismiss());
    await importDialog.locator('button.btn-primary').click();

    await page.waitForTimeout(1000);
    expect(importRequests).toEqual([]);
  });
});
