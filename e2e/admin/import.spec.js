import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';
import { BASE_URL } from '../helpers/env.js';
import { fixtureMapSvg, publishMap } from '../helpers/maps.js';
import { writeZip } from '../../src/server/storage/zip.js';

const MAP = '/admin/#/t/example/g/main/map';
const FRESH_MAP = '/admin/#/t/example/g/fresh/map';
const FRESH_WORKING = '/api/admin/t/example/g/fresh/map/working';
const TILED_SIGMA = fileURLToPath(
  new URL('../../test/fixtures/sigma/tileset-small.sigma', import.meta.url),
);
const SECTION_POINTS = '10,10 200,10 200,120 10,120';

/** A sigma file with one section and no other layer content. */
function sectionsOnlySigma() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="sections" data-name="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="${SECTION_POINTS}"/></g>
</svg>
`;
  const manifest = JSON.stringify({ sigma_version: '1.0', graveyard_id: 'fresh' });
  return writeZip([
    { name: 'manifest.json', data: manifest },
    { name: 'map.svg', data: svg },
  ]);
}

/** The points of the section with id s-A in a stored map. */
function sectionPoints(svg) {
  const tag = svg.match(/<polygon[^>]*\bid="s-A"[^>]*>/)?.[0] ?? '';
  return tag.match(/\bpoints="([^"]*)"/)?.[1];
}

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
  test('a graveyard with nothing saved takes a sections-only file, then a background keeps the sections', async ({
    page,
  }) => {
    await seedGraveyard({ slug: 'fresh', name: 'Fresh graveyard' });
    const emptyPath = path.join(mkdtempSync(path.join(tmpdir(), 'sigma-empty-')), 'sections.sigma');
    writeFileSync(emptyPath, sectionsOnlySigma());

    await loginAs(page, 'dev-admin');
    await page.goto(FRESH_MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();

    await page.getByTitle('Import map from sigma file').click();
    const importDialog = page.locator('dialog.import-dialog');
    await expect(importDialog).toBeVisible();
    await importDialog.locator('input[type="file"]').setInputFiles(emptyPath);

    const importResponses = [];
    page.on('response', (r) => {
      if (r.url().includes('/g/fresh/import') && r.request().method() === 'POST') {
        importResponses.push(r.status());
      }
    });
    page.once('dialog', (confirm) => confirm.accept());
    await importDialog.locator('button.btn-primary').click();
    await expect.poll(() => importResponses.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(importResponses).toEqual([200]);

    const imported = await page.context().request.get(FRESH_WORKING, {
      headers: { Origin: BASE_URL },
    });
    expect(imported.status()).toBe(200);
    const importedSvg = (await imported.json()).svg;
    expect(importedSvg).toContain('data-section="A"');
    expect(sectionPoints(importedSvg)).toBe(SECTION_POINTS);

    // Add a tiled background picture from the editor and check the sections again.
    await page.reload();
    await expect(page.locator('svg.canvas')).toBeVisible();
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/map/working') && r.request().method() === 'PUT' && r.ok(),
    );
    await page.locator('input[type="file"][accept*="sigma"]').setInputFiles(TILED_SIGMA);
    await saved;

    const stored = await page.context().request.get(FRESH_WORKING, {
      headers: { Origin: BASE_URL },
    });
    const storedSvg = (await stored.json()).svg;
    expect(sectionPoints(storedSvg)).toBe(SECTION_POINTS);
    const background = storedSvg.match(/<[^>]*data-tileset="[^"]*"[^>]*>/)?.[0] ?? '';
    expect(background).toContain('data-dx="0"');
    expect(background).toContain('data-dy="0"');
    expect(background).toContain('data-scale="1"');
  });
  test('the dialog offers drawing and background separately, also on a phone', async ({ page }) => {
    await seedGraveyard({ slug: 'phone', name: 'Phone graveyard' });
    await page.setViewportSize({ width: 375, height: 740 });
    await loginAs(page, 'dev-admin');
    await page.goto('/admin/#/t/example/g/phone/map');
    await expect(page.locator('svg.canvas')).toBeVisible();

    await page.getByTitle('Import map from sigma file').click();
    const importDialog = page.locator('dialog.import-dialog');
    await importDialog.locator('input[type="file"]').setInputFiles(TILED_SIGMA);

    // The tile package holds no drawing: that part is shown as missing.
    const vector = (value) => importDialog.locator(`input[name="merge_mode"][value="${value}"]`);
    const background = (value) =>
      importDialog.locator(`input[name="background_strategy"][value="${value}"]`);
    await expect(vector('skip')).toBeChecked();
    await expect(vector('additive')).toBeDisabled();
    await expect(background('merge')).toBeChecked();
    const run = importDialog.locator('button.btn-primary');
    await background('skip').check();
    await expect(run).toBeDisabled();
    await background('merge').check();

    const overflow = await importDialog.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/import-dialog-phone.png' });

    const imported = page.waitForEvent('framenavigated');
    page.once('dialog', (confirm) => confirm.accept());
    await run.click();
    await imported;
    await expect
      .poll(async () => {
        const res = await page.context().request.get('/api/admin/t/example/g/phone/map/working', {
          headers: { Origin: BASE_URL },
        });
        return res.ok() ? (await res.json()).svg : '';
      })
      .toContain('data-tileset=');
  });
});
