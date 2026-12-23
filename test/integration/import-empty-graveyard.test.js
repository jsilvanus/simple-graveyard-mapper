import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { writeZip } from '../../src/server/storage/zip.js';
import { withTenant } from '../../src/server/db/withTenant.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

/** A schema 1 map with a viewBox that differs from the empty placeholder. */
const FILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" data-sigma-schema="1">
  <g data-layer="sections" data-name="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="rows" data-name="rows" data-visible-default="true" data-sort="3"><polygon id="l-A-1" data-kind="line" data-section="A" data-line="1" points="0,110 40,110 40,120 0,120"/></g>
</svg>
`;

/** A saved map whose view box must survive an additive import. */
const SAVED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" data-sigma-schema="1">
  <g data-layer="background" data-name="background" data-visible-default="true" data-sort="0"/>
  <g data-layer="sections" data-name="sections" data-visible-default="true" data-sort="1"/>
  <g data-layer="rows" data-name="rows" data-visible-default="true" data-sort="3"/>
</svg>
`;

/** The points attribute of the element with this id; the save step may reorder attributes. */
function pointsOf(svg, id) {
  const tag = svg.match(new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`));
  assert.ok(tag, `element ${id} is on the map`);
  return tag[0].match(/\bpoints="([^"]*)"/)?.[1];
}

/** A file whose layer the empty placeholder does not have. */
const EXTRA_LAYER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" data-sigma-schema="1">
  <g data-layer="gravel" data-name="gravel" data-visible-default="true" data-sort="9"><polygon id="x-1" data-kind="area" points="5,5 9,5 9,9 5,9"/></g>
</svg>
`;

function sigmaZip(svg = FILE_SVG) {
  const manifest = JSON.stringify({ sigma_version: '1.0', graveyard_id: 'x' });
  return writeZip([
    { name: 'manifest.json', data: manifest },
    { name: 'map.svg', data: svg },
  ]);
}

describe('import into a graveyard with nothing saved', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `imp-${s}`;
  /** @type {Record<string, string>} */
  const cookies = {};
  /** @type {Awaited<ReturnType<typeof makeTenant>>} */
  let tenant;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    tenant = await makeTenant(app.pool, tenantSlug, ['empty', 'saved', 'layers']);
    const users = {
      mapper: { sub: `imp-mapper-${s}`, groupRights: { [tenantSlug]: ['view', 'map'] } },
      viewer: { sub: `imp-viewer-${s}`, groupRights: { [tenantSlug]: ['view'] } },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }

    // The "saved" graveyard has a working copy with its own view box.
    const save = await call('PUT', `${mapPath('saved')}/working`, cookies.mapper, {
      json: { svg: SAVED_SVG, lock_version: 0 },
    });
    assert.equal(save.status, 200, await save.clone().text());
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const graveyardPath = (graveyard) => `/api/admin/t/${tenantSlug}/g/${graveyard}`;
  const mapPath = (graveyard) => `${graveyardPath(graveyard)}/map`;

  function call(method, path, cookie, { json } = {}) {
    const headers = { origin: app.base };
    if (cookie) headers.cookie = cookie;
    let body;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    return fetch(`${app.base}${path}`, { method, headers, body, redirect: 'manual' });
  }

  function importCall(graveyard, mergeMode, cookie = cookies.mapper, svg = FILE_SVG) {
    const form = new FormData();
    form.append('sigma_file', new Blob([sigmaZip(svg)]), 'map.sigma');
    form.append('merge_mode', mergeMode);
    return fetch(`${app.base}${graveyardPath(graveyard)}/import`, {
      method: 'POST',
      headers: { origin: app.base, cookie },
      body: form,
      redirect: 'manual',
    });
  }

  async function working(graveyard) {
    const res = await call('GET', `${mapPath(graveyard)}/working`, cookies.viewer);
    assert.equal(res.status, 200);
    return (await res.json()).svg;
  }

  it('additive import into a graveyard with no working copy answers 200 and saves the file', async () => {
    const res = await importCall('empty', 'additive');
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.equal(body.imported_elements, 2);
    assert.equal(body.skipped_elements, undefined);

    const svg = await working('empty');
    assert.ok(svg.includes('data-section="A"'), 'the section is on the map');
    assert.ok(svg.includes('data-line="1"'), 'the row is on the map');
    assert.equal(pointsOf(svg, 's-A'), '0,0 100,0 100,100 0,100', 'the section keeps its points');
    assert.equal(pointsOf(svg, 'l-A-1'), '0,110 40,110 40,120 0,120', 'the row keeps its points');
    assert.ok(svg.includes('viewBox="0 0 640 480"'), 'the file view box is taken');
  });

  it('the import writes an audit record', async () => {
    const { rows } = await withTenant(app.pool, tenant.tenant.id, (client) =>
      client.query(
        "SELECT after FROM audit_events WHERE action = 'map.import' ORDER BY at DESC LIMIT 1",
      ),
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].after.merge_mode, 'additive');
    assert.equal(rows[0].after.imported_elements, 2);
  });

  it('a second additive import of the same file adds nothing twice', async () => {
    const res = await importCall('empty', 'additive');
    assert.equal(res.status, 200, await res.clone().text());
    assert.ok(!(await res.json()).imported_elements, 'no elements are reported as imported');

    const svg = await working('empty');
    assert.equal(svg.split('id="s-A"').length - 1, 1, 'the section appears once');
    assert.equal(svg.split('id="l-A-1"').length - 1, 1, 'the row appears once');
  });

  it('additive import into a saved map keeps that map view box', async () => {
    const res = await importCall('saved', 'additive');
    assert.equal(res.status, 200, await res.clone().text());

    const svg = await working('saved');
    assert.ok(svg.includes('viewBox="0 0 800 600"'), "the saved map's view box is kept");
    assert.ok(!svg.includes('viewBox="0 0 640 480"'), 'the file view box is not taken');
    assert.ok(svg.includes('data-section="A"'), 'the section is on the map');
  });

  it('fresh import into a graveyard with no working copy answers 200', async () => {
    const res = await importCall('empty', 'fresh');
    assert.equal(res.status, 200, await res.clone().text());
    assert.ok((await working('empty')).includes('data-section="A"'));
  });

  it('a layer the empty map lacks is created, so no element of the file is dropped', async () => {
    const res = await importCall('layers', 'additive', cookies.mapper, EXTRA_LAYER_SVG);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await res.json()).imported_elements, 1);

    const svg = await working('layers');
    assert.match(svg, /data-layer="gravel"/, 'the created layer is on the map');
    assert.equal(pointsOf(svg, 'x-1'), '5,5 9,5 9,9 5,9', 'the element keeps its points');
  });

  it('an unknown graveyard still answers 404', async () => {
    const res = await importCall('no-such-graveyard', 'additive');
    assert.equal(res.status, 404);
  });

  it('a user without the map right answers 403', async () => {
    const res = await importCall('empty', 'additive', cookies.viewer);
    assert.equal(res.status, 403);
  });
});
