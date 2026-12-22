import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { closeOwnerPool, resetDatabase, seedGraveyard, seedTenant } from '../helpers/db.js';
import { loginAs } from '../helpers/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SIGMA = path.join(here, '..', '..', 'test', 'fixtures', 'sigma', 'tileset-small.sigma');
const MAP = '/admin/#/t/example/g/main/map';
const WORKING = '/api/admin/t/example/g/main/map/working';

/** The background layer's inner XML, as stored. */
function backgroundLayer(svg) {
  const start = svg.indexOf('data-layer="background"');
  const from = svg.lastIndexOf('<g', start);
  const to = svg.indexOf('data-layer="sections"', start);
  return svg.slice(from, to === -1 ? undefined : to);
}

test.describe('background picture uploaded with the button survives a reload', () => {
  test.beforeEach(async () => {
    await resetDatabase();
    await seedTenant();
    await seedGraveyard();
  });

  test.afterAll(async () => {
    await closeOwnerPool();
  });

  test('upload, reload: the picture is still in the background layer', async ({ page }) => {
    await loginAs(page, 'dev-admin');
    await page.goto(MAP);
    await expect(page.locator('svg.canvas')).toBeVisible();

    // An older map: the background layer carries its own asset, with no items.
    await page.evaluate(async (url) => {
      const cur = await (await fetch(url)).json();
      const svg = cur.svg.replace(
        /<g data-layer="background"[^>]*\/>|<g([^>]*)data-layer="background"([^>]*)\/>/,
        '<g data-asset="00000000-0000-4000-8000-0000000000bb" data-dx="0" data-dy="0" data-layer="background" data-opacity="0.6" data-scale="1" data-visible-default="true"/>',
      );
      const r = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ svg, lock_version: cur.lock_version, base_svg: cur.svg }),
      });
      if (!r.ok) throw new Error(`seed failed ${r.status}`);
    }, WORKING);
    await page.reload();
    await expect(page.locator('svg.canvas')).toBeVisible();

    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/map/working') && r.request().method() === 'PUT' && r.ok(),
    );
    await page.locator('input[type="file"][accept*="sigma"]').setInputFiles(SIGMA);
    await saved;

    const stored = await page.evaluate(
      async (url) => (await (await fetch(url)).json()).svg,
      WORKING,
    );
    const layer = backgroundLayer(stored);
    expect(layer).toContain('data-tileset=');
    expect(stored.match(/data-tileset=/g)).toHaveLength(1);

    await page.reload();
    await expect(page.locator('svg.canvas')).toBeVisible();
    const reloaded = await page.evaluate(
      async (url) => (await (await fetch(url)).json()).svg,
      WORKING,
    );
    expect(backgroundLayer(reloaded)).toContain('data-tileset=');
  });
});
