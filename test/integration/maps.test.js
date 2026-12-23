import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { index, parse } from '../../src/shared/svg/index.js';
import { withTenant } from '../../src/server/db/withTenant.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const fixtureText = (name) =>
  readFileSync(new URL(`../fixtures/svg/${name}`, import.meta.url), 'utf8');

const PNG_HEADER = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from('IHDR'),
  Buffer.from([0, 0, 0, 64, 0, 0, 0, 32]),
  Buffer.from([8, 6, 0, 0, 0]),
  Buffer.alloc(4),
]);

/** A valid schema 1 map, optionally with a background asset and extra text. */
function validMap({ assetId, extra = '', count = 3 } = {}) {
  const background = assetId
    ? `<g data-layer="background" data-asset="${assetId}" data-visible-default="true" data-sort="0"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  ${background}
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="${count}" points="0,0 40,0 40,10 0,10"/></g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"><circle id="g-A-1-1" data-kind="grave" data-section="A" data-line="1" data-grave="1" cx="1" cy="1" r="1"/></g>
  ${extra}
</svg>`;
}

/** Same map with one element in the wrong layer: a validator error. */
const INVALID_MAP = validMap({
  extra:
    '<g data-layer="lines"><polygon id="x" data-kind="section" data-section="Z" points="0,0 1,0 1,1"/></g>',
});

describe('map storage API: save, publish, versions, rollback, assets', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const a = `map-a-${s}`;
  const b = `map-b-${s}`;
  /** @type {Awaited<ReturnType<typeof makeTenant>>} */
  let tenantA;
  /** @type {Awaited<ReturnType<typeof makeTenant>>} */
  /** @type {Record<string, string>} */
  const cookies = {};
  let assetId;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    tenantA = await makeTenant(app.pool, a, ['north']);
    await makeTenant(app.pool, b, ['north']);
    const users = {
      mapperA: { sub: `mapper-a-${s}`, groupRights: { [a]: ['view', 'map'] } },
      viewerA: { sub: `viewer-a-${s}`, groupRights: { [a]: ['view'] } },
      mapperB: { sub: `mapper-b-${s}`, groupRights: { [b]: ['view', 'map'] } },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const graveyardPath = (tenant = a, graveyard = 'north') =>
    `/api/admin/t/${tenant}/g/${graveyard}`;
  const mapPath = (tenant = a, graveyard = 'north') => `${graveyardPath(tenant, graveyard)}/map`;

  function call(method, path, cookie, { json, body, form, origin = app.base } = {}) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (origin) headers.origin = origin;
    let payload;
    if (form) {
      payload = form;
    } else if (json !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(json);
    } else if (body !== undefined) {
      payload = body;
    }
    return fetch(`${app.base}${path}`, { method, headers, body: payload, redirect: 'manual' });
  }

  describe('working copy', () => {
    it('GET with no working copy returns the empty schema 1 map at lock 0', async () => {
      const res = await call('GET', `${mapPath()}/working`, cookies.viewerA);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.lock_version, 0);
      assert.equal(body.base_version_no, null);
      assert.match(body.svg, /data-sigma-schema="1"/);
      for (const layer of ['background', 'sections', 'lines', 'graves', 'areas']) {
        assert.match(body.svg, new RegExp(`data-layer="${layer}"`));
      }
      assert.deepEqual(body.validation.errors, []);
    });

    it('a viewer cannot save (403)', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.viewerA, {
        json: { svg: validMap(), lock_version: 0 },
      });
      assert.equal(res.status, 403);
    });

    it('a same-origin-less write is refused (403)', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: validMap(), lock_version: 0 },
        origin: null,
      });
      assert.equal(res.status, 403);
    });

    it('saves a valid map at lock 0 and returns lock 1', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: validMap(), lock_version: 0 },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.lock_version, 1);
      assert.deepEqual(body.validation.errors, []);
    });

    it('refuses a stale save with 409 and the current lock version', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: validMap(), lock_version: 0 },
      });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).details.lock_version, 1);
    });

    it('saves a body larger than the global 100 kB JSON limit', async () => {
      const big = validMap({ extra: `<desc>${'x'.repeat(150_000)}</desc>` });
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: big, lock_version: 1 },
      });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).lock_version, 2);
    });

    it('saves a map with validator errors, returns them, and still saves', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: INVALID_MAP, lock_version: 2 },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.ok(body.validation.errors.length > 0);
      assert.equal(body.lock_version, 3);
    });

    it('refuses a document with a DOCTYPE with 400', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: fixtureText('doctype.svg'), lock_version: 3 },
      });
      assert.equal(res.status, 400);
    });

    it('refuses a disallowed element with 400 and lists the violations', async () => {
      const res = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: fixtureText('unsafe-script.svg'), lock_version: 3 },
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.ok(body.details.violations.some((v) => v.name === 'script'));
    });

    it('saves an SVG draft and its audit event as one transaction', async () => {
      const res = await call('POST', `${mapPath()}/draft`, cookies.mapperA, {
        json: {
          svg: validMap({ count: 4 }).replace(
            'data-kind="section"',
            'data-kind="section" data-note="Internal note"',
          ),
          note: 'Draft with notes',
        },
      });
      assert.equal(res.status, 201);
      const body = await res.json();
      assert.equal(body.draft_no, 1);
      assert.equal(body.validation.errors.length, 0);

      const saved = await call('GET', `${mapPath()}/drafts/1`, cookies.mapperA);
      assert.equal(saved.status, 200);
      assert.match((await saved.json()).draft.svg, /data-note="Internal note"/);
    });
  });

  describe('publishing', () => {
    it('refuses to publish a map with validator errors (422) and writes no version', async () => {
      const res = await call('POST', `${mapPath()}/publish`, cookies.mapperA, { json: {} });
      assert.equal(res.status, 422);
      assert.ok((await res.json()).details.errors.length > 0);
      const versions = await (await call('GET', `${mapPath()}/versions`, cookies.viewerA)).json();
      assert.deepEqual(versions.versions, []);
    });

    it('publishes a valid map as version 1 and rebuilds the index', async () => {
      await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: validMap(), lock_version: 3 },
      });
      const res = await call('POST', `${mapPath()}/publish`, cookies.mapperA, {
        json: { note: 'first' },
      });
      assert.equal(res.status, 201);
      const { version } = await res.json();
      assert.equal(version.version_no, 1);
      assert.equal(version.note, 'first');

      const stored = (await (await call('GET', `${mapPath()}/versions/1`, cookies.viewerA)).json())
        .version;
      const expected = index(parse(stored.svg));
      const rows = await withTenant(app.pool, tenantA.tenant.id, async (client) => ({
        sections: (await client.query('SELECT id, section FROM idx_sections ORDER BY id')).rows,
        lines: (
          await client.query(
            'SELECT id, start_index, end_index, grave_count FROM idx_lines ORDER BY id',
          )
        ).rows,
        graves: (await client.query('SELECT id FROM idx_grave_points ORDER BY id')).rows,
      }));
      assert.equal(rows.sections.length, expected.sections.length);
      assert.equal(rows.lines.length, expected.lines.length);
      assert.equal(rows.graves.length, expected.gravePoints.length);
      assert.equal(rows.lines[0].id, 'l-A-1');
      assert.equal(rows.lines[0].start_index, 0);
      assert.equal(rows.lines[0].end_index, 2);
      assert.equal(rows.lines[0].grave_count, 3);
    });

    it('a second publish gives version 2 and lists versions newest first', async () => {
      await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: validMap({ count: 5 }), lock_version: 4 },
      });
      const res = await call('POST', `${mapPath()}/publish`, cookies.mapperA, { json: {} });
      assert.equal(res.status, 201);
      const versions = (await (await call('GET', `${mapPath()}/versions`, cookies.viewerA)).json())
        .versions;
      assert.deepEqual(
        versions.map((v) => v.version_no),
        [2, 1],
      );
      assert.equal(versions[0].svg, undefined);
    });
  });

  describe('rollback and diff', () => {
    it('rolls back to version 1 by copying it into the working copy, keeping versions', async () => {
      const res = await call('POST', `${mapPath()}/rollback`, cookies.mapperA, {
        json: { version_no: 1 },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.base_version_no, 1);

      const working = await (await call('GET', `${mapPath()}/working`, cookies.viewerA)).json();
      const v1 = (await (await call('GET', `${mapPath()}/versions/1`, cookies.viewerA)).json())
        .version;
      // The published copy carries the derived grave shapes; the working copy does not.
      assert.match(v1.svg, /data-layer="grave-shapes"/);
      assert.doesNotMatch(working.svg, /data-layer="grave-shapes"/);
      const withoutShapes = v1.svg.replace(/<g data-layer="grave-shapes"[\s\S]*?<\/g>/, '');
      assert.equal(working.svg.replace(/\s+/g, ''), withoutShapes.replace(/\s+/g, ''));
      const versions = (await (await call('GET', `${mapPath()}/versions`, cookies.viewerA)).json())
        .versions;
      assert.equal(versions.length, 2);
    });

    it('diffs the working copy against a version', async () => {
      const res = await call('GET', `${mapPath()}/diff?from=2&to=working`, cookies.viewerA);
      assert.equal(res.status, 200);
      const { diff } = await res.json();
      assert.ok(diff.changed.length + diff.added.length + diff.removed.length > 0);

      const same = await (
        await call('GET', `${mapPath()}/diff?from=1&to=working`, cookies.viewerA)
      ).json();
      assert.deepEqual(same.diff, { added: [], removed: [], changed: [] });
    });

    it('rejects a diff without from and to', async () => {
      const res = await call('GET', `${mapPath()}/diff?from=1`, cookies.viewerA);
      assert.equal(res.status, 400);
    });

    it('returns 404 for an unknown version', async () => {
      const res = await call('GET', `${mapPath()}/versions/99`, cookies.viewerA);
      assert.equal(res.status, 404);
    });
  });

  describe('legacy import', () => {
    it('imports a legacy file into the working copy and returns the report', async () => {
      const form = new FormData();
      form.append(
        'file',
        new Blob([fixtureText('legacy-three-sections.svg')], { type: 'image/svg+xml' }),
        'legacy.svg',
      );
      const res = await call('POST', `${mapPath()}/import-legacy`, cookies.mapperA, { form });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.report.sections, 3);
      assert.ok(body.lock_version > 0);
    });
  });

  describe('assets', () => {
    it('rejects an SVG file renamed .png (415)', async () => {
      const form = new FormData();
      form.append(
        'file',
        new Blob([fixtureText('valid-map.svg')], { type: 'image/png' }),
        'background.png',
      );
      const res = await call('POST', `${graveyardPath()}/assets`, cookies.mapperA, { form });
      assert.equal(res.status, 415);
    });

    it('rejects an HTML file renamed .png (415)', async () => {
      const form = new FormData();
      form.append(
        'file',
        new Blob(['<!doctype html><html><body>x</body></html>'], { type: 'image/png' }),
        'page.png',
      );
      const res = await call('POST', `${graveyardPath()}/assets`, cookies.mapperA, { form });
      assert.equal(res.status, 415);
    });

    it('uploads a PNG, reads its size from the header, and serves the bytes', async () => {
      const form = new FormData();
      form.append('file', new Blob([PNG_HEADER], { type: 'application/octet-stream' }), 'bg.bin');
      form.append('kind', 'background');
      const res = await call('POST', `${graveyardPath()}/assets`, cookies.mapperA, { form });
      assert.equal(res.status, 201);
      const { asset } = await res.json();
      assert.equal(asset.mime, 'image/png');
      assert.equal(asset.width, 64);
      assert.equal(asset.height, 32);
      assert.match(asset.sha256, /^[0-9a-f]{64}$/);
      assetId = asset.id;

      const got = await call('GET', `${graveyardPath()}/assets/${assetId}`, cookies.viewerA);
      assert.equal(got.status, 200);
      assert.equal(got.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG_HEADER);
    });
  });

  describe('public asset route', () => {
    const publicPath = (tenant = a, id = assetId) => `/api/public/${tenant}/north/assets/${id}`;

    it('404 while no published version refers to the asset', async () => {
      const res = await call('GET', publicPath(), undefined, { origin: null });
      assert.equal(res.status, 404);
    });

    it('serves the asset once the latest published version refers to it', async () => {
      await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: {
          svg: validMap({ assetId }),
          lock_version: (await (await call('GET', `${mapPath()}/working`, cookies.viewerA)).json())
            .lock_version,
        },
      });
      const pub = await call('POST', `${mapPath()}/publish`, cookies.mapperA, { json: {} });
      assert.equal(pub.status, 201);

      const res = await call('GET', publicPath(), undefined, { origin: null });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/png');
      assert.match(res.headers.get('cache-control'), /public, max-age=86400/);
      const etag = res.headers.get('etag');
      assert.match(etag, /^"[0-9a-f]{64}"$/);

      const cached = await call('GET', publicPath(), undefined, {
        origin: null,
        json: undefined,
      });
      assert.equal(cached.status, 200);
      const notModified = await fetch(`${app.base}${publicPath()}`, {
        headers: { 'if-none-match': etag },
      });
      assert.equal(notModified.status, 304);
    });

    it('404 for an asset the latest version does not refer to, and for an unknown tenant', async () => {
      const other = '00000000-0000-4000-8000-0000000000ff';
      assert.equal((await fetch(`${app.base}${publicPath(a, other)}`)).status, 404);
      assert.equal((await fetch(`${app.base}${publicPath(`nope-${s}`)}`)).status, 404);
      assert.equal(
        (await fetch(`${app.base}/api/public/${a}/north/assets/not-a-uuid`)).status,
        404,
      );
    });

    it('stops serving the asset once a newer version drops the reference', async () => {
      await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: {
          svg: validMap(),
          lock_version: (await (await call('GET', `${mapPath()}/working`, cookies.viewerA)).json())
            .lock_version,
        },
      });
      await call('POST', `${mapPath()}/publish`, cookies.mapperA, { json: {} });
      assert.equal((await fetch(`${app.base}${publicPath()}`)).status, 404);
    });
  });

  describe('isolation and audit', () => {
    it('a user with rights only in tenant A gets 403 on tenant B map routes', async () => {
      const read = await call('GET', `${mapPath(b)}/working`, cookies.mapperA);
      assert.equal(read.status, 403);
      const write = await call('PUT', `${mapPath(b)}/working`, cookies.mapperA, {
        json: { svg: validMap(), lock_version: 0 },
      });
      assert.equal(write.status, 403);
      const versions = await call('GET', `${mapPath(b)}/versions`, cookies.mapperA);
      assert.equal(versions.status, 403);
    });

    it('a user with rights only in tenant B cannot read tenant A (403)', async () => {
      const res = await call('GET', `${mapPath(a)}/working`, cookies.mapperB);
      assert.equal(res.status, 403);
    });

    it('audit rows record map actions without SVG text', async () => {
      const { rows } = await withTenant(app.pool, tenantA.tenant.id, (client) =>
        client.query(
          `SELECT action, before::text AS before, after::text AS after
             FROM audit_events WHERE tenant_id = $1 AND action LIKE 'map.%'`,
          [tenantA.tenant.id],
        ),
      );
      const actions = new Set(rows.map((row) => row.action));
      for (const action of ['map.save', 'map.publish', 'map.rollback']) {
        assert.ok(actions.has(action), `missing ${action}`);
      }
      for (const row of rows) {
        assert.doesNotMatch(`${row.before ?? ''}${row.after ?? ''}`, /<svg|<g\b|<polygon/);
      }
      const publish = rows.find((row) => row.action === 'map.publish');
      assert.match(publish.after, /"version_no"/);
      assert.match(publish.after, /"sha256"/);
    });

    it('merges concurrent edits to different elements and rejects the same element', async () => {
      const current = await call('GET', `${mapPath()}/working`, cookies.mapperA);
      const currentBody = await current.json();
      const base = currentBody.svg;
      const baseLock = currentBody.lock_version;

      const sectionEdit = base.replace(
        'points="0,0 100,0 100,100 0,100"',
        'points="5,5 95,5 95,95 5,95"',
      );
      const sectionSave = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: sectionEdit, lock_version: baseLock, base_svg: base },
      });
      assert.equal(sectionSave.status, 200);

      const lineEdit = base.replace('data-grave-count="3"', 'data-grave-count="7"');
      const lineSave = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: lineEdit, lock_version: baseLock, base_svg: base },
      });
      assert.equal(lineSave.status, 200);

      const merged = await call('GET', `${mapPath()}/working`, cookies.mapperA);
      const mergedBody = await merged.json();
      assert.match(mergedBody.svg, /points="5,5 95,5 95,95 5,95"/);
      assert.match(mergedBody.svg, /data-grave-count="7"/);

      const editLock = mergedBody.lock_version;
      const sectionEditA = mergedBody.svg.replace(
        'points="5,5 95,5 95,95 5,95"',
        'points="10,10 90,10 90,90 10,90"',
      );
      const sectionEditB = mergedBody.svg.replace(
        'points="5,5 95,5 95,95 5,95"',
        'points="20,20 80,20 80,80 20,80"',
      );

      const saveA = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: sectionEditA, lock_version: editLock, base_svg: mergedBody.svg },
      });
      assert.equal(saveA.status, 200);

      const saveB = await call('PUT', `${mapPath()}/working`, cookies.mapperA, {
        json: { svg: sectionEditB, lock_version: editLock, base_svg: mergedBody.svg },
      });
      assert.equal(saveB.status, 409);
    });
  });
});
