/* global document */
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { BASE_URL, EMBED_TEST_ORIGIN, EMBED_TEST_PORT } from '../helpers/env.js';
import { closeOwnerPool } from '../helpers/db.js';
import { addGrave } from '../helpers/graves.js';
import { seedPublishedMap } from '../helpers/publicSetup.js';

/** Port of the second origin that is NOT in CORS_ORIGINS. */
const DENIED_PORT = EMBED_TEST_PORT + 1;
const DENIED_ORIGIN = `http://127.0.0.1:${DENIED_PORT}`;

/**
 * A host page on another origin: it loads the embed script from the app and
 * puts one widget on the page.
 * @param {string} attrs extra attributes for the widget element
 */
function hostPage(attrs) {
  return `<!doctype html>
<html lang="fi">
  <head><meta charset="utf-8"><title>Embed host</title></head>
  <body>
    <h1>Isäntäsivu</h1>
    <div id="widget" data-sigma-map="example/main" ${attrs}></div>
    <script src="${BASE_URL}/embed/v1.js"></script>
  </body>
</html>`;
}

/** @type {import('node:http').Server[]} */
const hosts = [];

test.describe('embed widget on another origin', () => {
  test.beforeAll(async () => {
    const allowed = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.url === '/search') {
        res.end(hostPage('data-sigma-height="360" data-sigma-search'));
        return;
      }
      res.end(hostPage('data-sigma-height="360" data-sigma-layers="sections,lines"'));
    });
    const denied = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(hostPage(''));
    });
    await new Promise((resolve) => allowed.listen(EMBED_TEST_PORT, '127.0.0.1', resolve));
    await new Promise((resolve) => denied.listen(DENIED_PORT, '127.0.0.1', resolve));
    hosts.push(allowed, denied);
  });

  test.afterAll(async () => {
    await Promise.all(hosts.map((server) => new Promise((resolve) => server.close(resolve))));
    await closeOwnerPool();
  });

  test.beforeEach(async ({ page }) => {
    await seedPublishedMap(page);
  });

  test('the script is served as JavaScript with long cache for the versioned name', async ({
    request,
  }) => {
    const versioned = await request.get('/embed/v1.js');
    expect(versioned.status()).toBe(200);
    expect(versioned.headers()['content-type']).toContain('text/javascript');
    expect(versioned.headers()['cache-control']).toContain('immutable');
    expect(versioned.headers()['cross-origin-resource-policy']).toBe('cross-origin');

    const latest = await request.get('/embed.js');
    expect(latest.status()).toBe(200);
    expect(latest.headers()['cache-control']).toContain('max-age=300');
  });

  test('renders the map inside a shadow root from an allowed origin', async ({ page }) => {
    await page.goto(`${EMBED_TEST_ORIGIN}/`);
    const shadowSvg = page.locator('#widget').locator('.sm-svg');
    await expect(shadowSvg).toBeAttached();
    await expect(page.locator('#widget').locator('[data-kind="line"]').first()).toBeAttached();

    // The map lives in the shadow root: the host page has no map markup of its own.
    const lightDomSvg = await page.evaluate(() => document.querySelectorAll('.sm-svg').length);
    expect(lightDomSvg).toBe(0);
    const shadowInfo = await page.evaluate(() => {
      const root = document.getElementById('widget').shadowRoot;
      return {
        height: root.querySelector('.sm-viewport').getBoundingClientRect().height,
        graves: root.querySelectorAll('[data-kind="grave"]').length,
        buildings: root.querySelectorAll('[data-kind="building"]').length,
      };
    });
    expect(shadowInfo.height).toBe(360);
    expect(shadowInfo.graves).toBe(0);
    // data-sigma-layers limited the layers to sections and lines.
    expect(shadowInfo.buildings).toBe(0);
  });

  test('the widget controls work inside the shadow root', async ({ page }) => {
    await page.goto(`${EMBED_TEST_ORIGIN}/`);
    const svg = page.locator('#widget').locator('.sm-svg');
    await expect(svg).toBeAttached();
    const before = await svg.getAttribute('viewBox');
    await page.locator('#widget').getByRole('button', { name: 'Lähennä' }).click();
    await expect.poll(() => svg.getAttribute('viewBox')).not.toBe(before);
  });

  test('a disallowed origin gets no data from the API and says so', async ({ page }) => {
    await page.goto(`${DENIED_ORIGIN}/`);
    const status = page.locator('#widget').getByRole('status');
    await expect(status).toHaveText('Yhteys palvelimeen epäonnistui.');
    await expect(page.locator('#widget').locator('.sm-svg [data-kind]')).toHaveCount(0);
  });

  test('the search widget finds a grave and highlights it inside the shadow root', async ({
    page,
  }) => {
    await addGrave({ code: 'A.1.1', name: 'Anna Testi', birth: '1931-04-12' });
    await page.goto(`${EMBED_TEST_ORIGIN}/search`);
    const widget = page.locator('#widget');
    await expect(widget.locator('.sm-svg')).toBeAttached();
    await widget.locator('#sm-search-name').fill('anna');
    await widget.getByRole('button', { name: 'Hae', exact: true }).click();
    await widget.locator('.sm-search-results button').first().click();
    await expect(widget.locator('.sm-card')).toContainText('Tämä rivi, katso hauta 1');
    await expect(widget.locator('.sm-svg .sm-grave-estimated')).toHaveCount(1);
  });
});
