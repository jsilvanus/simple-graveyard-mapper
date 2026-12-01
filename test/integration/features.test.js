import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from('IHDR'),
  Buffer.from([0, 0, 0, 64, 0, 0, 0, 32]),
  Buffer.from([8, 6, 0, 0, 0]),
  Buffer.alloc(4),
]);

/** Valid map with a building and a temporary path, both drawn. */
function mapWith({ buildingId, pathId }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-sigma-schema="1">
  <g data-layer="sections" data-visible-default="true" data-sort="1"><polygon id="s-A" data-kind="section" data-section="A" points="0,0 100,0 100,100 0,100"/></g>
  <g data-layer="buildings" data-visible-default="true" data-sort="2"><polygon id="f-b" data-kind="building" data-feature="${buildingId}" data-name="Kappeli" points="10,10 20,10 20,20 10,20"/></g>
  <g data-layer="paths" data-visible-default="true" data-sort="3"><polyline id="f-p" data-kind="path" data-feature="${pathId}" data-name="Polku" points="30,30 60,60"/></g>
</svg>`;
}

describe('features and photos (P7)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenant = `feat-${s}`;
  /** @type {Record<string, string>} */
  const cookies = {};
  const base = `/api/admin/t/${tenant}/g/north`;
  let photoAssetId;
  let buildingId;
  let tenantId;
  let pathId;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    const made = await makeTenant(app.pool, tenant, ['north']);
    tenantId = made.tenant.id;
    const users = {
      mapper: { sub: `feat-mapper-${s}`, groupRights: { [tenant]: ['view', 'map'] } },
      viewer: { sub: `feat-viewer-${s}`, groupRights: { [tenant]: ['view'] } },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  function call(method, path, cookie, json) {
    const headers = { origin: app.base };
    if (cookie) headers.cookie = cookie;
    let body;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    return fetch(`${app.base}${path}`, { method, headers, body, redirect: 'manual' });
  }

  it('viewers can read but not write; mappers create, edit and delete features', async () => {
    const denied = await call('POST', `${base}/features`, cookies.viewer, {
      kind: 'statue',
      name: 'Patsas',
    });
    assert.equal(denied.status, 403);

    const created = await call('POST', `${base}/features`, cookies.mapper, {
      kind: 'building',
      name: 'Kappeli',
      url: 'https://example.org/kappeli',
    });
    assert.equal(created.status, 201);
    buildingId = (await created.json()).feature.id;

    const path = await call('POST', `${base}/features`, cookies.mapper, {
      kind: 'path',
      name: 'Polku',
      temporary: true,
      valid_from: '2000-01-01',
      valid_to: '2000-01-31',
    });
    pathId = (await path.json()).feature.id;

    const listed = await call('GET', `${base}/features`, cookies.viewer);
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).features.length, 2);

    const renamed = await call('PATCH', `${base}/features/${buildingId}`, cookies.mapper, {
      name: 'Kappeli 2',
    });
    assert.equal((await renamed.json()).feature.name, 'Kappeli 2');
  });

  it('rejects bad input: unknown kind, javascript links, inverted validity', async () => {
    const kind = await call('POST', `${base}/features`, cookies.mapper, {
      kind: 'castle',
      name: 'X',
    });
    assert.equal(kind.status, 400);
    const link = await call('PATCH', `${base}/features/${buildingId}`, cookies.mapper, {
      url: 'javascript:alert(1)',
    });
    assert.equal(link.status, 400);
    const range = await call('PATCH', `${base}/features/${pathId}`, cookies.mapper, {
      valid_from: '2030-01-02',
      valid_to: '2030-01-01',
    });
    assert.equal(range.status, 400);
  });

  it('attaches a photo asset to a feature and edits its caption', async () => {
    const form = new FormData();
    form.append('kind', 'photo');
    form.append('file', new Blob([PNG], { type: 'image/png' }), 'kappeli.png');
    const upload = await fetch(`${app.base}${base}/assets`, {
      method: 'POST',
      headers: { cookie: cookies.mapper, origin: app.base },
      body: form,
    });
    assert.equal(upload.status, 201);
    photoAssetId = (await upload.json()).asset.id;

    const added = await call('POST', `${base}/features/${buildingId}/photos`, cookies.mapper, {
      asset_id: photoAssetId,
      caption: 'Etelästä',
    });
    assert.equal(added.status, 201);
    const photo = (await added.json()).photo;

    const captioned = await call(
      'PATCH',
      `${base}/features/${buildingId}/photos/${photo.id}`,
      cookies.mapper,
      { caption: 'Idästä' },
    );
    assert.equal((await captioned.json()).photo.caption, 'Idästä');

    const removed = await call(
      'DELETE',
      `${base}/features/${buildingId}/photos/${photo.id}`,
      cookies.mapper,
    );
    assert.equal(removed.status, 204);

    const again = await call('POST', `${base}/features/${buildingId}/photos`, cookies.mapper, {
      asset_id: photoAssetId,
    });
    assert.equal(again.status, 201);
  });

  it('public feature is 404 until published, then served with its photo', async () => {
    const publicPath = `/api/public/${tenant}/north/features/${buildingId}`;
    assert.equal((await call('GET', publicPath)).status, 404);

    const working = await call('PUT', `${base}/map/working`, cookies.mapper, {
      svg: mapWith({ buildingId, pathId }),
      lock_version: 0,
    });
    assert.equal(working.status, 200);
    const published = await call('POST', `${base}/map/publish`, cookies.mapper, { note: 't' });
    assert.equal(published.status, 201);

    const body = await (await call('GET', publicPath)).json();
    assert.equal(body.name, 'Kappeli 2');
    assert.equal(body.url, 'https://example.org/kappeli');
    assert.equal(body.photos.length, 1);
    assert.equal(body.photos[0].caption, '');

    const photoRes = await call('GET', `/api/public/${tenant}/north/assets/${photoAssetId}`);
    assert.equal(photoRes.status, 200);
  });

  it('hides an expired temporary path from the public, even when drawn', async () => {
    const res = await call('GET', `/api/public/${tenant}/north/features/${pathId}`);
    assert.equal(res.status, 404);
  });

  it('writes audit events for feature changes', async () => {
    const { rows } = await withTenant(app.pool, tenantId, (client) =>
      client.query(`SELECT action FROM audit_events WHERE action LIKE 'feature.%'`),
    );
    const actions = new Set(rows.map((r) => r.action));
    for (const action of ['feature.create', 'feature.update', 'feature.photo_add']) {
      assert.ok(actions.has(action), `missing ${action}`);
    }
  });
});
