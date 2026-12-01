import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { denyKeysSql, entryCovers, parseDenyEntry } from '../../src/server/graves/denied.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');

/** Grave codes used by the SQL/JS agreement table. */
const TABLE_GRAVES = [
  'II.1.1',
  'II.12.1',
  'II.12.7',
  'II.12.7.a',
  'II.12.7.b',
  'II.12.8.a',
  'II.120.1',
  'II.1.12',
  'II.13.2.b',
  'III.1.1',
  'III.1.1.a',
];

/** Entries (as typed) for the agreement table. */
const TABLE_ENTRIES = [
  'II.*',
  'II.12.*',
  'II.1.*',
  'II.12.7',
  'II.12.7.*',
  'II.12.7.a',
  'III.1.1.a',
  'III.*',
];

describe('deny-list wildcards (P12b)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const slug = `deny-${suffix()}`;
  let tenantId;
  let graveyardId;
  let adminCookie;
  let viewerCookie;

  /** Graves for the HTTP tests: [code, status]. */
  const graves = [
    ['A.1.1', 'active'],
    ['A.1.2.a', 'active'],
    ['A.1.2.b', 'active'],
    ['A.1.5', 'active'],
    ['A.2.1.a', 'active'],
    ['A.2.5', 'active'],
    ['B.3.1', 'active'],
  ];

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({});
    const made = await makeTenant(app.pool, slug, ['north']);
    tenantId = made.tenant.id;
    graveyardId = made.graveyards[0].id;

    await withTenant(app.pool, tenantId, async (client) => {
      await saveWorkingText(client, {
        tenantId,
        graveyardId,
        userSub: 'integration',
        svgText: validMap,
      });
      await publishWorking(client, { tenantId, graveyardId, userSub: 'integration', note: 'p12b' });
    });

    for (const [code, status] of [...graves, ...TABLE_GRAVES.map((c) => [c, 'active'])]) {
      await insertGrave(code, status);
    }

    adminCookie = await cookieFor(app.config, app.pool, {
      sub: `admin-${suffix()}`,
      groupRights: { [slug]: ['view', 'graves', 'admin'] },
    });
    viewerCookie = await cookieFor(app.config, app.pool, {
      sub: `viewer-${suffix()}`,
      groupRights: { [slug]: ['view'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  /** @param {string} code @param {string} status */
  async function insertGrave(code, status) {
    const [section, line, place, slot] = code.split('.');
    await withTenant(owner, tenantId, (client) =>
      client.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, slot, name, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          tenantId,
          graveyardId,
          code,
          section,
          Number(line),
          Number(place),
          slot ?? null,
          `Vainaja ${code}`,
          status,
        ],
      ),
    );
  }

  const base = () => `/api/admin/t/${slug}/g/north`;
  /** @param {string} method @param {string} path @param {string} cookie @param {unknown} [json] */
  function call(method, path, cookie, json) {
    const headers = { cookie, origin: app.base };
    let body;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    return fetch(`${app.base}${path}`, { method, headers, body, redirect: 'manual' });
  }
  const pub = (path) => fetch(`${app.base}/api/public/${slug}/north${path}`);

  /** Rows are read as the tenant, so row-level security applies as in production. */
  async function ownerQuery(sql, params) {
    return withTenant(owner, tenantId, (client) => client.query(sql, params));
  }

  async function graveStatus(code) {
    const { rows } = await ownerQuery(
      'SELECT status FROM graves WHERE graveyard_id = $1 AND grave_code = $2',
      [graveyardId, code],
    );
    return rows.map((r) => r.status);
  }

  async function clearDenied() {
    await withTenant(owner, tenantId, (client) =>
      client.query('DELETE FROM denied_codes WHERE graveyard_id = $1', [graveyardId]),
    );
  }

  describe('SQL and JS agree on the deny rule', () => {
    for (const entry of TABLE_ENTRIES) {
      it(`entry ${entry}: the SQL keys select the same graves as entryCovers`, async () => {
        await clearDenied();
        const stored = parseDenyEntry(entry);
        assert.equal(stored.ok, true, entry);
        await withTenant(owner, tenantId, (client) =>
          client.query(
            `INSERT INTO denied_codes (tenant_id, graveyard_id, grave_code, created_by)
             VALUES ($1, $2, $3, 'integration')`,
            [tenantId, graveyardId, stored.value],
          ),
        );

        const sqlCovered = await withTenant(app.pool, tenantId, async (client) => {
          const { rows } = await client.query(
            `SELECT g.grave_code FROM graves g
              WHERE g.graveyard_id = $1 AND g.grave_code = ANY($2::text[])
                AND EXISTS (
                  SELECT 1 FROM denied_codes d
                   WHERE d.graveyard_id = g.graveyard_id AND d.grave_code = ANY(${denyKeysSql('g')}))`,
            [graveyardId, TABLE_GRAVES],
          );
          return rows.map((r) => r.grave_code).sort();
        });
        const jsCovered = TABLE_GRAVES.filter((code) => entryCovers(entry, code)).sort();
        assert.deepEqual(sqlCovered, jsCovered);
      });
    }
  });

  describe('HTTP and the public surfaces', () => {
    before(clearDenied);

    it('refuses a misplaced or unsupported wildcard with 400', async () => {
      for (const bad of ['*', '*.1.*', 'A.1*', 'A.*.7', 'A.1.2.a.*']) {
        const res = await call('POST', `${base()}/denied-codes`, adminCookie, { grave_code: bad });
        assert.equal(res.status, 400, bad);
      }
      const res = await call('GET', `${base()}/denied-codes`, adminCookie);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.denied_codes.length, 0, 'nothing was stored');
    });

    it('adding A.1.* hides every active grave on line 1 of section A and reports the count', async () => {
      const res = await call('POST', `${base()}/denied-codes`, adminCookie, {
        grave_code: 'A.1.*',
        reason: 'test',
      });
      assert.equal(res.status, 201);
      const body = await res.json();
      assert.equal(body.hidden, 4);
      assert.equal(body.denied_code.grave_code, 'A.1.*');
      assert.deepEqual(await graveStatus('A.1.2.b'), ['hidden']);
      assert.deepEqual(await graveStatus('A.2.5'), ['active']);
    });

    it('lists the entry with its covered count when asked, and without it otherwise', async () => {
      const plain = await (await call('GET', `${base()}/denied-codes`, adminCookie)).json();
      assert.equal(plain.denied_codes[0].covered_count, undefined);

      const counted = await (
        await call('GET', `${base()}/denied-codes?with_counts=1`, adminCookie)
      ).json();
      const entry = counted.denied_codes.find((d) => d.grave_code === 'A.1.*');
      assert.equal(entry.covered_count, 4);
    });

    it('public search leaves out covered graves', async () => {
      const res = await fetch(`${app.base}/api/public/${slug}/north/graves/search?name=Vainaja`);
      const codes = (await res.json()).results.map((r) => r.grave_code);
      assert.equal(
        codes.some((c) => c.startsWith('A.1.')),
        false,
      );
      assert.ok(codes.includes('A.2.5'));
    });

    it('public locate treats covered graves as not found, and uncovered ones as found', async () => {
      assert.equal((await pub('/locate/A.1.1')).status, 404);
      assert.equal((await pub('/locate/A.1.2.a')).status, 404);
      assert.equal((await pub('/locate/A.2.5')).status, 200);
    });

    it('refuses to make a covered grave active again while the entry stands', async () => {
      const { rows } = await ownerQuery(
        "SELECT id FROM graves WHERE graveyard_id = $1 AND grave_code = 'A.1.5'",
        [graveyardId],
      );
      const res = await call('PATCH', `${base()}/graves/${rows[0].id}`, adminCookie, {
        status: 'active',
      });
      assert.equal(res.status, 409);
    });

    it('stores a place wildcard as the place, so the same entry cannot be added twice', async () => {
      const first = await call('POST', `${base()}/denied-codes`, adminCookie, {
        grave_code: 'A.2.1',
      });
      assert.equal(first.status, 201);
      const again = await call('POST', `${base()}/denied-codes`, adminCookie, {
        grave_code: 'A.2.1.*',
      });
      assert.equal(again.status, 409);
    });

    it('removing an entry does not unhide graves', async () => {
      const res = await call(
        'DELETE',
        `${base()}/denied-codes/${encodeURIComponent('A.1.*')}`,
        adminCookie,
      );
      assert.equal(res.status, 204);
      assert.deepEqual(await graveStatus('A.1.1'), ['hidden']);
      assert.equal((await pub('/locate/A.1.1')).status, 404, 'hidden stays hidden');
    });

    it('only staff with the graves right may change the deny list', async () => {
      const res = await call('POST', `${base()}/denied-codes`, viewerCookie, { grave_code: 'B.*' });
      assert.equal(res.status, 403);
    });
  });
});
