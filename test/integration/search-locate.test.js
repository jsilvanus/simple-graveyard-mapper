import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');
const CORS_ORIGIN = 'https://embed.example.test';

describe('public search and locate (P9)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const slug = `srch-${suffix()}`;
  let tenantId;
  let northId;
  let adminCookie;
  let viewerCookie;

  /** Graves: [name, code, status, birthDate, birthYear, deathDate, deathYear]. */
  const graves = [
    ['Anna Äiti Testi', 'A.1.1', 'active', '1931-04-12', null, null, 1990],
    ['Kalle Koivu', 'A.1.2.a', 'active', null, 1931, '2001-05-03', null],
    ['Maija Koivu', 'A.1.2.b', 'active', null, null, null, null],
    ['Piilo Hidden', 'A.1.3', 'hidden', null, null, null, null],
    ['Kielto Denied', 'A.1.4', 'active', null, null, null, null],
    ['Slotdeny Ahven', 'A.1.6.a', 'active', null, null, null, null],
    ['Slotb Visible', 'A.1.6.b', 'active', null, null, null, null],
    ['Kaukana Ei Kartalla', 'A.9.1', 'active', null, null, null, null],
    ['Kolmas Kaksi', 'A.2.1.a', 'active', null, null, null, null],
    ['Pitka Out', 'A.2.5', 'active', null, null, null, null],
  ];
  const denied = [
    ['A.1.4', 'tester'],
    ['A.1.6.a', 'tester'],
  ];

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { CORS_ORIGINS: CORS_ORIGIN } });
    const made = await makeTenant(app.pool, slug, ['north']);
    tenantId = made.tenant.id;
    northId = made.graveyards[0].id;

    await withTenant(app.pool, tenantId, async (client) => {
      await saveWorkingText(client, {
        tenantId,
        graveyardId: northId,
        userSub: 'integration',
        svgText: validMap,
      });
      await publishWorking(client, {
        tenantId,
        graveyardId: northId,
        userSub: 'integration',
        note: 'p9',
      });
    });

    for (const [name, code, status, birthDate, birthYear, deathDate, deathYear] of graves) {
      const [section, line, place, slot] = code.split('.');
      await owner.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, slot, name,
                             status, birth_date, birth_year, death_date, death_year)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          tenantId,
          northId,
          code,
          section,
          Number(line),
          Number(place),
          slot ?? null,
          name,
          status,
          birthDate,
          birthYear,
          deathDate,
          deathYear,
        ],
      );
    }
    for (const [code, by] of denied) {
      await owner.query(
        `INSERT INTO denied_codes (tenant_id, graveyard_id, grave_code, created_by) VALUES ($1, $2, $3, $4)`,
        [tenantId, northId, code, by],
      );
    }

    // Many graves for the pagination test.
    for (let n = 1; n <= 25; n += 1) {
      await owner.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, name, status)
         VALUES ($1, $2, $3, 'B', 3, $4, $5, 'active')`,
        [tenantId, northId, `B.3.${n}`, n, `Sivu Nimi ${String(n).padStart(2, '0')}`],
      );
    }

    const config = app.config;
    adminCookie = await cookieFor(config, app.pool, {
      sub: `admin-${suffix()}`,
      groupRights: { [slug]: ['view', 'graves', 'admin'] },
    });
    viewerCookie = await cookieFor(config, app.pool, {
      sub: `viewer-${suffix()}`,
      groupRights: { [slug]: ['view'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const pub = (path, headers = {}) =>
    fetch(`${app.base}/api/public/${slug}/north${path}`, { headers });
  const staff = (path, cookie = adminCookie) =>
    fetch(`${app.base}/api/admin/t/${slug}/g/north${path}`, { headers: { cookie } });

  async function search(query) {
    const res = await pub(`/graves/search?${new URLSearchParams(query)}`);
    return { status: res.status, body: await res.json() };
  }

  describe('search', () => {
    it('answers 400 for a name shorter than three characters', async () => {
      assert.equal((await search({ name: 'An' })).status, 400);
    });

    it('matches any word that starts with the query, case-insensitively, with Finnish letters', async () => {
      const byWord = await search({ name: 'testi' });
      assert.deepEqual(
        byWord.body.results.map((r) => r.grave_code),
        ['A.1.1'],
      );
      const byFirst = await search({ name: 'ANNA' });
      assert.equal(byFirst.body.results[0].name, 'Anna Äiti Testi');
      const umlaut = await search({ name: 'Äiti' });
      assert.equal(umlaut.body.results.length, 1);
    });

    it('requires every query word to match some word of the name', async () => {
      const both = await search({ name: 'anna testi' });
      assert.equal(both.body.results.length, 1);
      const miss = await search({ name: 'anna koivu' });
      assert.equal(miss.body.results.length, 0);
    });

    it('returns exactly the four result keys, with birth and death as date, year or null', async () => {
      const { body } = await search({ name: 'Anna' });
      const [row] = body.results;
      assert.deepEqual(Object.keys(row).sort(), ['birth', 'death', 'grave_code', 'name']);
      assert.equal(row.birth, '1931-04-12');
      assert.equal(row.death, '1990');
      const kalle = (await search({ name: 'Kalle' })).body.results[0];
      assert.equal(kalle.birth, '1931');
      assert.equal(kalle.death, '2001-05-03');
    });

    it('narrows by a birth year, a full birth date, and a death year', async () => {
      assert.equal((await search({ name: 'Kalle', birth: '1931' })).body.results.length, 1);
      assert.equal((await search({ name: 'Kalle', birth: '1930' })).body.results.length, 0);
      assert.equal((await search({ name: 'Anna', birth: '1931-04-12' })).body.results.length, 1);
      assert.equal((await search({ name: 'Anna', birth: '1931-04-13' })).body.results.length, 0);
      assert.equal((await search({ name: 'Anna', death: '1990' })).body.results.length, 1);
      assert.equal((await search({ name: 'Anna', death: '1991' })).body.results.length, 0);
    });

    it('never returns hidden, denied-by-place or denied-by-slot graves', async () => {
      assert.equal((await search({ name: 'Piilo' })).body.results.length, 0);
      assert.equal((await search({ name: 'Kielto' })).body.results.length, 0);
      assert.equal((await search({ name: 'Slotdeny' })).body.results.length, 0);
      assert.equal((await search({ name: 'Slotb' })).body.results.length, 1);
    });

    it('pages over 20 results with a stable cursor and no duplicates', async () => {
      const first = await search({ name: 'Sivu' });
      assert.equal(first.body.results.length, 20);
      assert.ok(first.body.next_cursor);
      const second = await search({ name: 'Sivu', cursor: first.body.next_cursor });
      assert.equal(second.body.results.length, 5);
      assert.equal(second.body.next_cursor, null);
      const names = [...first.body.results, ...second.body.results].map((r) => r.name);
      assert.equal(new Set(names).size, 25);
      assert.equal(names[0], 'Sivu Nimi 01');
    });

    it('rejects a broken cursor', async () => {
      assert.equal((await search({ name: 'Sivu', cursor: 'garbage!!' })).status, 400);
    });

    it('sends CORS headers on the search route', async () => {
      const res = await pub('/graves/search?name=Anna', { Origin: CORS_ORIGIN });
      assert.equal(res.headers.get('access-control-allow-origin'), CORS_ORIGIN);
    });
  });

  describe('locate', () => {
    it('locates an estimated grave with its row ids and burial count, and no names', async () => {
      const res = await pub('/locate/A.1.1');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.point_kind, 'estimated');
      assert.ok(body.point && typeof body.point.x === 'number');
      assert.deepEqual(body.sides, ['a', 'b']);
      assert.deepEqual(body.row_ids, ['l-A-1-a', 'l-A-1-b']);
      assert.equal(body.burials_at_place, 1);
      assert.equal(JSON.stringify(body).includes('Anna'), false);
      assert.equal('reason' in body, false);
    });

    it('uses the manual point when one exists for the place', async () => {
      const body = await (await pub('/locate/A.2.1.a')).json();
      assert.equal(body.point_kind, 'manual');
      assert.deepEqual(body.point, { x: 12.35, y: 15 });
    });

    it('counts burials at a place across slots a and b', async () => {
      const body = await (await pub('/locate/A.1.2.a')).json();
      assert.equal(body.burials_at_place, 2);
    });

    it('answers 404 for hidden, denied, unknown and off-map codes, and for a malformed code', async () => {
      assert.equal((await pub('/locate/A.1.3')).status, 404);
      assert.equal((await pub('/locate/A.1.4')).status, 404);
      assert.equal((await pub('/locate/A.1.6.a')).status, 404);
      assert.equal((await pub('/locate/A.1.99')).status, 404);
      assert.equal((await pub('/locate/A.9.1')).status, 404);
      assert.equal((await pub('/locate/nonsense')).status, 404);
    });

    it('returns a point-less result for a place out of range of its line', async () => {
      const body = await (await pub('/locate/A.2.5')).json();
      assert.equal(body.point, null);
      assert.equal(body.point_kind, 'none');
    });

    it('gives staff the reason and the grave rows, names included', async () => {
      const off = await (await staff('/locate/A.9.1')).json();
      assert.equal(off.reason, 'line_not_on_map');
      const hidden = await (await staff('/locate/A.1.3')).json();
      assert.equal(hidden.reason, 'hidden');
      assert.ok(hidden.graves.some((g) => g.name === 'Piilo Hidden'));
      const out = await (await staff('/locate/A.2.5')).json();
      assert.equal(out.reason, 'out_of_range');
    });

    it('answers staff routes only with a view right', async () => {
      assert.equal((await staff('/locate/A.1.1', viewerCookie)).status, 200);
      assert.equal(
        (await fetch(`${app.base}/api/admin/t/${slug}/g/north/locate/A.1.1`)).status,
        401,
      );
    });

    it('lists graves whose line is missing from the published map', async () => {
      const body = await (await staff('/graves/missing-lines')).json();
      const keys = body.lines.map((l) => `${l.section}.${l.line}`);
      assert.ok(keys.includes('A.9'));
      assert.ok(keys.includes('B.3'));
      assert.equal(keys.includes('A.1'), false);
      const a9 = body.lines.find((l) => l.section === 'A' && l.line === 9);
      assert.equal(a9.grave_count, 1);
    });
  });
});
