import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { readZip } from '../../src/server/storage/zip.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

/** A small valid schema 1 map: one section, one line, one grave. */
const MAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="background" data-visible-default="true" data-sort="0"/>
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="lines" data-visible-default="true" data-sort="2"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="1" points="0,0 40,0 40,10 0,10"/></g>
  <g data-layer="graves" data-visible-default="false" data-sort="3"><circle id="g-A-1-1" data-kind="grave" data-section="A" data-line="1" data-grave="1" cx="1" cy="1" r="1"/></g>
</svg>`;

/**
 * Regression test for the map export routes. Before the fix, both
 * `/export` and `/export-preview` were registered without the
 * `/t/:tenant/g/:graveyard` prefix, so every call answered "Not found",
 * and the export query passed the wrong arguments to `getEditHistory`.
 */
describe('map export: preview and .sigma download', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `exp-${s}`;
  /** @type {Record<string, string>} */
  const cookies = {};

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenantSlug, ['north']);
    const users = {
      mapper: { sub: `exp-mapper-${s}`, groupRights: { [tenantSlug]: ['view', 'map'] } },
      viewer: { sub: `exp-viewer-${s}`, groupRights: { [tenantSlug]: ['view'] } },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const graveyardPath = `/api/admin/t/${tenantSlug}/g/north`;

  function call(method, path, cookie, { json } = {}) {
    const headers = { origin: app.base };
    if (cookie) headers.cookie = cookie;
    let payload;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(json);
    }
    return fetch(`${app.base}${path}`, { method, headers, body: payload, redirect: 'manual' });
  }

  it('preview answers 404 "Map not found" (route matched) when there is no working copy', async () => {
    const res = await call('GET', `${graveyardPath}/export-preview`, cookies.viewer);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error, 'Map not found');
  });

  it('saves a working copy, then preview returns a size for a viewer', async () => {
    const save = await call('PUT', `${graveyardPath}/map/working`, cookies.mapper, {
      json: { svg: MAP_SVG, lock_version: 0 },
    });
    assert.equal(save.status, 200, await save.clone().text());

    const res = await call('GET', `${graveyardPath}/export-preview`, cookies.viewer);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(typeof body.estimated_size, 'number');
    assert.ok(body.svg_size > 0);
  });

  it('export downloads a .sigma zip that contains the drawn map', async () => {
    const res = await call('POST', `${graveyardPath}/export`, cookies.mapper, { json: {} });
    assert.equal(res.status, 200, await res.clone().text());
    assert.match(res.headers.get('content-type') ?? '', /application\/sigma\+zip/);

    const entries = readZip(Buffer.from(await res.arrayBuffer()), {
      maxEntries: 20,
      maxEntryBytes: 10 * 1024 * 1024,
      maxTotalBytes: 20 * 1024 * 1024,
    });
    assert.ok(entries.has('map.svg'), 'map.svg is in the archive');
    assert.ok(entries.has('manifest.json'), 'manifest.json is in the archive');

    const svg = entries.get('map.svg').toString('utf8');
    assert.equal((svg.match(/data-kind="grave"/g) ?? []).length, 1);
    assert.equal((svg.match(/data-kind="section"/g) ?? []).length, 1);
    assert.equal((svg.match(/data-kind="line"/g) ?? []).length, 1);
  });

  it('export is refused for a viewer without map rights', async () => {
    const res = await call('POST', `${graveyardPath}/export`, cookies.viewer, { json: {} });
    assert.equal(res.status, 403);
  });
});
