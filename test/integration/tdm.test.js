// TDM reservation (P12): headers on every response, the generated policy and
// tdmrep.json, the notice in public JSON, and who may change the tenant texts.
// Texts are tenant configuration; the fixtures use "Example Parish" only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { createLogger } from '../../src/server/logger.js';
import { createPublicRouter } from '../../src/server/routes/public.js';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');
const SAMPLE_ID = '11111111-2222-4333-8444-555555555555';
const DEFAULT_NOTICE =
  'Hautatiedot ovat vain henkilökohtaiseen käyttöön. Kaikenlainen teksti- ja tiedonlouhinta on kielletty.';

describe('TDM reservation', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const slug = `tdm-${s}`;
  const otherSlug = `tdmo-${s}`;
  /** @type {Record<string, string>} */
  const cookies = {};
  /** @type {{ id: string }} */
  let tenant;
  /** @type {string} */
  let northId;

  /** @param {string} path @param {{ cookie?: string, json?: unknown, method?: string, origin?: string }} [options] */
  const call = (path, { cookie, json, method, origin } = {}) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (origin) headers.origin = origin;
    if (json !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${app.base}${path}`, {
      method: method ?? (json !== undefined ? 'PATCH' : 'GET'),
      headers,
      body: json !== undefined ? JSON.stringify(json) : undefined,
      redirect: 'manual',
    });
  };
  /** @param {Response} res */
  const json = async (res) => JSON.parse(await res.text());
  const settingsPath = `/api/admin/t/${slug}/settings`;
  /** @param {unknown} body */
  const patch = (cookie, body) => call(settingsPath, { cookie, json: body, origin: app.base });

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    const made = await makeTenant(app.pool, slug, ['north']);
    tenant = made.tenant;
    northId = made.graveyards[0].id;
    await makeTenant(app.pool, otherSlug, ['north']);
    await withTenant(app.pool, tenant.id, async (client) => {
      await saveWorkingText(client, {
        tenantId: tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        svgText: validMap,
      });
      await publishWorking(client, {
        tenantId: tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        note: 'tdm',
      });
    });
    const users = {
      admin: { sub: `tdm-admin-${s}`, groupRights: { [slug]: ['view', 'graves', 'admin'] } },
      viewer: { sub: `tdm-viewer-${s}`, groupRights: { [slug]: ['view'] } },
      outsider: { sub: `tdm-outsider-${s}`, groupRights: { [otherSlug]: ['view', 'admin'] } },
      platform: { sub: `tdm-platform-${s}`, platformAdmin: true },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  describe('headers', () => {
    it('every public GET route sends tdm-reservation: 1 and the tenant policy', async () => {
      // The paths come from the router itself, so a new route is covered without editing this list.
      const probe = createPublicRouter({
        pool: app.pool,
        storage: /** @type {any} */ (null),
        corsOrigins: [],
        baseUrl: app.base,
        logger: createLogger('silent'),
      });
      const paths = probe.stack
        .filter((layer) => layer.route && layer.route.methods.get)
        .map((layer) => layer.route.path);
      assert.ok(paths.length >= 6, `expected the public GET routes, got ${paths.length}`);
      const fill = (path) =>
        path
          .replace(':tenant', slug)
          .replace(':graveyard', 'north')
          .replace(':code', '1.1.1')
          .replace(':id', SAMPLE_ID);
      const expectedPolicy = `${app.base}/api/public/${slug}/tdm-policy.json`;
      for (const path of paths) {
        const res = await call(`/api/public${fill(path)}`);
        await res.arrayBuffer();
        assert.equal(res.headers.get('tdm-reservation'), '1', path);
        // Global routes such as /catalog name no tenant, so they have no tenant policy.
        if (path.includes(':tenant')) {
          assert.equal(res.headers.get('tdm-policy'), expectedPolicy, path);
        }
      }
    });

    it('the map and search pages send the headers and the meta tags', async () => {
      for (const prefix of ['m', 's']) {
        const res = await call(`/${prefix}/${slug}/north`);
        const html = await res.text();
        assert.equal(res.headers.get('tdm-reservation'), '1');
        assert.equal(
          res.headers.get('tdm-policy'),
          `${app.base}/api/public/${slug}/tdm-policy.json`,
        );
        if (res.status === 200) {
          assert.match(html, /<meta name="tdm-reservation" content="1">/);
          assert.match(html, /<meta name="tdm-policy" content="[^"]+\/tdm-policy\.json">/);
        }
      }
    });

    it('admin, asset and well-known responses carry the reservation too', async () => {
      for (const path of [
        '/api/admin/me',
        '/.well-known/tdmrep.json',
        '/healthz',
        '/embed/v1.js',
      ]) {
        const res = await call(path);
        await res.arrayBuffer();
        assert.equal(res.headers.get('tdm-reservation'), '1', path);
      }
    });
  });

  describe('before any settings', () => {
    it('the notice is the generic text, with no request sentence', async () => {
      const meta = await json(await call(`/api/public/${slug}/north/meta`));
      assert.deepEqual(meta.notice, {
        tdm_reservation: 1,
        tdm_policy: `${app.base}/api/public/${slug}/tdm-policy.json`,
        text: DEFAULT_NOTICE,
        request: null,
        email: null,
        lang: 'fi',
      });
    });

    it('the policy document is served as JSON-LD with the TDM prohibition', async () => {
      const res = await call(`/api/public/${slug}/tdm-policy.json`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /application\/ld\+json/);
      const policy = await json(res);
      assert.equal(policy['@type'], 'Offer');
      assert.equal(policy.profile, 'http://www.w3.org/ns/tdmrep');
      assert.equal(policy.uid, `${app.base}/api/public/${slug}/tdm-policy.json`);
      assert.deepEqual(policy.permission, []);
      assert.equal(policy.prohibition[0].action, 'tdm:mine');
      assert.equal('note' in policy, false);
    });

    it('an unknown tenant has no policy (404)', async () => {
      assert.equal((await call('/api/public/no-such-tenant-xyz/tdm-policy.json')).status, 404);
    });

    it('the well-known file lists every tenant and ends with the catch-all', async () => {
      const res = await call('/.well-known/tdmrep.json');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('cache-control') ?? '', /max-age=3600/);
      const entries = await json(res);
      assert.ok(Array.isArray(entries));
      const mine = entries.filter((entry) => entry.location.includes(`/${slug}/`));
      assert.deepEqual(
        mine.map((entry) => entry.location),
        [`/api/public/${slug}/*`, `/m/${slug}/*`, `/s/${slug}/*`],
      );
      for (const entry of mine) {
        assert.equal(entry['tdm-reservation'], 1);
        assert.equal(entry['tdm-policy'], `${app.base}/api/public/${slug}/tdm-policy.json`);
      }
      assert.deepEqual(entries.at(-1), { location: '/*', 'tdm-reservation': 1 });
    });
  });

  describe('changing the texts', () => {
    it('refuses a viewer, an outsider and an anonymous caller', async () => {
      const body = { grave_data_notice: 'Nope.' };
      assert.equal((await patch(cookies.viewer, body)).status, 403);
      assert.equal((await patch(cookies.outsider, body)).status, 403);
      assert.equal((await patch(undefined, body)).status, 401);
    });

    it('lets a tenant admin set the texts and the contact', async () => {
      const res = await patch(cookies.admin, {
        rights_holder_name: 'Example Rights Office',
        rights_holder_email: 'rights@example.test',
        grave_data_notice: 'Oma <b>teksti</b> & "lainaus".',
        grave_data_request: 'Pyydä lupaa {email}, {name}.',
        tdm_policy_url: 'https://policies.example.test/tdm.json',
      });
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.settings.rights_holder_email, 'rights@example.test');
      assert.equal(body.notice.request, 'Pyydä lupaa rights@example.test, Example Rights Office.');
    });

    it('lets a platform admin set the texts too', async () => {
      const res = await patch(cookies.platform, { grave_data_request: 'Pyydä {email}.' });
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.notice.request, 'Pyydä rights@example.test.');
      // The other fields stay as they were.
      assert.equal(body.settings.rights_holder_name, 'Example Rights Office');
    });

    it('returns the tenant text verbatim on the public meta and search', async () => {
      await patch(cookies.admin, { grave_data_notice: 'Oma <b>teksti</b> & "lainaus".' });
      const meta = await json(await call(`/api/public/${slug}/north/meta`));
      assert.equal(meta.notice.text, 'Oma <b>teksti</b> & "lainaus".');
      assert.equal(meta.notice.email, 'rights@example.test');
      assert.equal(meta.notice.tdm_policy, 'https://policies.example.test/tdm.json');

      const search = await json(await call(`/api/public/${slug}/north/graves/search?name=Anna`));
      assert.equal(search.notice.text, 'Oma <b>teksti</b> & "lainaus".');
      assert.ok(Array.isArray(search.results));
      for (const result of search.results) {
        assert.deepEqual(Object.keys(result).sort(), ['birth', 'death', 'grave_code', 'name']);
      }
    });

    it('points the headers at the custom policy and the policy document keeps its own URL', async () => {
      const page = await call(`/api/public/${slug}/north/meta`);
      await page.arrayBuffer();
      assert.equal(page.headers.get('tdm-policy'), 'https://policies.example.test/tdm.json');

      const policy = await json(await call(`/api/public/${slug}/tdm-policy.json`));
      assert.equal(policy.uid, `${app.base}/api/public/${slug}/tdm-policy.json`);
      assert.deepEqual(policy.assigner, {
        name: 'Example Rights Office',
        'vcard:hasEmail': 'mailto:rights@example.test',
      });
      assert.equal(policy.note, 'Pyydä rights@example.test.');

      const wellKnown = await json(await call('/.well-known/tdmrep.json'));
      const mine = wellKnown.filter((entry) => entry.location.includes(`/${slug}/`));
      for (const entry of mine) {
        assert.equal(entry['tdm-policy'], 'https://policies.example.test/tdm.json');
      }
    });

    it('clearing a field goes back to the generated policy', async () => {
      const res = await patch(cookies.admin, { tdm_policy_url: null });
      assert.equal(res.status, 200);
      const page = await call(`/api/public/${slug}/north/meta`);
      await page.arrayBuffer();
      assert.equal(
        page.headers.get('tdm-policy'),
        `${app.base}/api/public/${slug}/tdm-policy.json`,
      );
    });

    it('refuses invalid values and keeps the stored ones', async () => {
      const before = await json(await call(settingsPath, { cookie: cookies.admin }));
      const cases = [
        { rights_holder_email: 'not-an-email' },
        { tdm_policy_url: 'http://policies.example.test/tdm.json' },
        { grave_data_notice: 'x'.repeat(1001) },
        {},
      ];
      for (const body of cases) {
        const res = await patch(cookies.admin, body);
        assert.equal(res.status, 400, JSON.stringify(body));
      }
      const after = await json(await call(settingsPath, { cookie: cookies.admin }));
      assert.deepEqual(after.settings, before.settings);
    });

    it('writes audit rows that name the changed fields, never the contact', async () => {
      const rows = (
        await owner.query(
          `SELECT action, after FROM audit_events
            WHERE tenant_id = $1 AND action = 'tenant.settings_update'
            ORDER BY at`,
          [tenant.id],
        )
      ).rows;
      assert.ok(rows.length >= 2);
      const named = new Set();
      for (const row of rows) {
        assert.ok(Array.isArray(row.after.changed));
        for (const field of row.after.changed) named.add(field);
        assert.equal(JSON.stringify(row.after).includes('rights@example.test'), false);
      }
      assert.ok(named.has('rights_holder_email'));
      assert.ok(named.has('tdm_policy_url'));
    });

    it('a public feature carries the notice too', async () => {
      const { rows } = await owner.query(
        `INSERT INTO features (tenant_id, graveyard_id, kind, name, created_by, updated_by)
         VALUES ($1, $2, 'building', 'Kappeli', 'integration', 'integration')
         RETURNING id`,
        [tenant.id, northId],
      );
      const featureId = rows[0].id;
      // A public feature is served only when the published map draws it.
      const featureMap = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="buildings" data-visible-default="true" data-sort="2"><polygon id="f-tdm" data-kind="building" data-feature="${featureId}" data-name="Kappeli" points="10,10 20,10 20,20 10,20"/></g>
</svg>`;
      await withTenant(app.pool, tenant.id, async (client) => {
        await saveWorkingText(client, {
          tenantId: tenant.id,
          graveyardId: northId,
          userSub: 'integration',
          svgText: featureMap,
        });
        await publishWorking(client, {
          tenantId: tenant.id,
          graveyardId: northId,
          userSub: 'integration',
          note: 'tdm feature',
        });
      });
      const res = await call(`/api/public/${slug}/north/features/${featureId}`);
      assert.equal(res.status, 200);
      const feature = await json(res);
      assert.equal(feature.name, 'Kappeli');
      assert.equal(feature.notice.text, 'Oma <b>teksti</b> & "lainaus".');
      assert.equal(feature.notice.tdm_reservation, 1);
    });

    it('the staff notice for the graves page matches the public one', async () => {
      const staff = await json(
        await call(`/api/admin/t/${slug}/tdm-notice`, { cookie: cookies.viewer }),
      );
      const pub = await json(await call(`/api/public/${slug}/north/meta`));
      assert.deepEqual(staff.notice, pub.notice);
      assert.equal(
        (await call(`/api/admin/t/${slug}/tdm-notice`, { cookie: cookies.outsider })).status,
        403,
      );
    });
  });
});
