import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { makeTenant, startApp, suffix } from './auth-harness.js';

const ALLOWED_ORIGIN = 'https://embed.example.test';
const MANIFEST_PATH = new URL('../../dist/.vite/manifest.json', import.meta.url);
const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');

describe('public map API and page', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const slug = `pub-${s}`;
  /** @type {{ id: string }} */
  let tenant;
  /** @type {string} */
  let northId;
  /** @type {string} */
  let version1Etag;

  /** @param {string} path @param {Record<string, string>} [headers] */
  const get = (path, headers = {}) => fetch(`${app.base}${path}`, { headers, redirect: 'manual' });
  const api = (path, headers) => get(`/api/public/${slug}${path}`, headers);

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { CORS_ORIGINS: ALLOWED_ORIGIN } });
    const made = await makeTenant(app.pool, slug, ['north', 'south']);
    tenant = made.tenant;
    northId = made.graveyards[0].id;
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  /** Writes and publishes the fixture map as the north graveyard. */
  async function publishNorth(svgText) {
    await withTenant(app.pool, tenant.id, async (client) => {
      await saveWorkingText(client, {
        tenantId: tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        svgText,
      });
      await publishWorking(client, {
        tenantId: tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        note: 'test',
      });
    });
  }

  describe('before anything is published', () => {
    it('answers 404 for meta and map, and lists no graveyards', async () => {
      assert.equal((await api('/north/meta')).status, 404);
      assert.equal((await api('/north/map')).status, 404);
      const list = await api('');
      assert.equal(list.status, 200);
      assert.deepEqual((await list.json()).graveyards, []);
    });

    it('answers 404 for unknown tenants, graveyards and malformed slugs', async () => {
      assert.equal((await get('/api/public/no-such-tenant-xyz')).status, 404);
      assert.equal((await api('/no-such-graveyard/meta')).status, 404);
      assert.equal((await api('/NOT_A_SLUG/map')).status, 404);
    });
  });

  describe('after publishing', () => {
    before(async () => {
      await publishNorth(validMap);
    });

    it('meta lists the layers without graves or background, and the version', async () => {
      const res = await api('/north/meta');
      assert.equal(res.status, 200);
      const meta = await res.json();
      assert.equal(meta.name, 'north of ' + slug);
      assert.equal(meta.version_no, 1);
      const kinds = meta.layers.map((layer) => layer.kind);
      assert.ok(kinds.includes('sections'));
      assert.ok(kinds.includes('lines'));
      assert.ok(!kinds.includes('graves'));
      assert.ok(!kinds.includes('background'));
      assert.equal(meta.background, null, 'the fixture refers to an asset that does not exist');
      assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
    });

    it('the map never contains the graves layer, grave points or slots', async () => {
      const res = await api('/north/map');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /^image\/svg\+xml/);
      const text = await res.text();
      // data-grave-count is a per-line total on the line element, not a grave point.
      assert.ok(!/\sdata-grave="/.test(text));
      assert.ok(!/\sdata-slot="/.test(text));
      assert.ok(!/data-kind="grave"/.test(text));
      assert.ok(!text.includes('data-layer="graves"'));
      assert.ok(text.includes('data-layer="sections"'));
    });

    it('the map keeps only the requested layers', async () => {
      const text = await (await api('/north/map?layers=lines')).text();
      assert.ok(text.includes('data-layer="lines"'));
      assert.ok(!text.includes('data-layer="sections"'));
      assert.ok(!text.includes('data-layer="buildings"'));
    });

    it('the background layer is left out unless background=1', async () => {
      const without = await (await api('/north/map')).text();
      assert.ok(!without.includes('data-layer="background"'));
      const withBg = await (await api('/north/map?background=1')).text();
      assert.ok(withBg.includes('data-layer="background"'));
    });

    it('rejects unknown layers and bad flags with 400', async () => {
      assert.equal((await api('/north/map?layers=nope')).status, 400);
      assert.equal((await api('/north/map?background=2')).status, 400);
    });

    it('sends an ETag and answers 304 to a matching If-None-Match', async () => {
      const first = await api('/north/map?layers=lines');
      const etag = first.headers.get('etag');
      assert.match(etag, /^"1-[0-9a-f]{16}"$/);
      version1Etag = etag;
      await first.text();
      const second = await api('/north/map?layers=lines', { 'If-None-Match': etag });
      assert.equal(second.status, 304);
      const other = await api('/north/map?layers=sections');
      assert.notEqual(other.headers.get('etag'), etag, 'another layer set has another ETag');
      await other.text();
    });

    it('lists only graveyards that have a published version', async () => {
      const list = await (await api('')).json();
      assert.deepEqual(list.graveyards, [{ slug: 'north', name: 'north of ' + slug }]);
      assert.equal(list.tenant.slug, slug);
    });

    it('a new publish changes the ETag', async () => {
      await publishNorth(validMap.replace('data-sigma-schema="1"', 'data-sigma-schema="1"'));
      const res = await api('/north/map?layers=lines', { 'If-None-Match': version1Etag });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('etag'), /^"2-/);
      await res.text();
    });
  });

  describe('CORS on /api/public only', () => {
    it('echoes an allowed origin exactly and never sends credentials headers', async () => {
      const res = await api('/north/meta', { Origin: ALLOWED_ORIGIN });
      assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
      assert.equal(res.headers.get('access-control-allow-credentials'), null);
      assert.match(res.headers.get('vary') ?? '', /Origin/);
    });

    it('sends no allow-origin header for other origins, trailing slashes or null', async () => {
      for (const origin of ['https://evil.example.test', `${ALLOWED_ORIGIN}/`, 'null']) {
        const res = await api('/north/meta', { Origin: origin });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
      }
    });

    it('answers a preflight from an allowed origin and refuses one from another', async () => {
      const allowed = await fetch(`${app.base}/api/public/${slug}/north/map`, {
        method: 'OPTIONS',
        headers: { Origin: ALLOWED_ORIGIN, 'Access-Control-Request-Method': 'GET' },
      });
      assert.equal(allowed.status, 204);
      assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
      assert.match(allowed.headers.get('access-control-allow-methods') ?? '', /GET/);

      const denied = await fetch(`${app.base}/api/public/${slug}/north/map`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.test' },
      });
      assert.equal(denied.status, 405);
      assert.equal(denied.headers.get('access-control-allow-origin'), null);
    });

    it('refuses non-GET methods on the public API', async () => {
      const res = await fetch(`${app.base}/api/public/${slug}/north/map`, {
        method: 'POST',
        headers: { Origin: ALLOWED_ORIGIN },
      });
      assert.equal(res.status, 405);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
    });

    it('the admin API never sends CORS headers', async () => {
      const res = await get('/api/admin/me', { Origin: ALLOWED_ORIGIN });
      assert.equal(res.headers.get('access-control-allow-origin'), null);
    });
  });

  describe('public page', () => {
    it('serves the shell with a CSP and no inline script, when the bundle is built', async (t) => {
      if (!existsSync(MANIFEST_PATH)) {
        t.skip('dist/ is not built; run npm run build first');
        return;
      }
      const res = await get(`/m/${slug}/north`);
      assert.equal(res.status, 200);
      const csp = res.headers.get('content-security-policy');
      assert.match(csp, /script-src 'self'/);
      assert.match(csp, /frame-ancestors \*/);
      const html = await res.text();
      assert.match(html, /<script type="module" src="[^"]*\/assets\/public-[^"]+\.js"><\/script>/);
      assert.ok(!/<script(?![^>]*src=)/.test(html), 'no inline script');
      assert.match(html, /property="og:title" content="north of /);
      assert.match(html, /data-api-base="[^"]*\/api\/public"/);
    });

    it('answers 404 for an unknown graveyard', async () => {
      assert.equal((await get(`/m/${slug}/no-such-graveyard`)).status, 404);
    });
  });
});
