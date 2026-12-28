import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { writeZip } from '../../src/server/storage/zip.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" data-sigma-schema="1">
  <g data-layer="sections" data-name="sections" data-visible-default="true" data-sort="1"/>
</svg>
`;

/**
 * Makes COMMIT fail for any transaction that sent the marker, in its SQL or values.
 * A route that replies before COMMIT would still report success.
 */
function failCommitAfter(pool, marker) {
  const connect = pool.connect;
  pool.connect = (callback) => {
    if (callback) return connect.call(pool, callback);
    return connect.call(pool).then((client) => {
      const { query, release } = client;
      let marked = false;
      client.query = async (text, values) => {
        if (JSON.stringify([text, values]).includes(marker)) marked = true;
        if (marked && text === 'COMMIT') throw new Error('commit failed');
        return query.call(client, text, values);
      };
      client.release = (...args) => {
        client.query = query;
        client.release = release;
        return release.apply(client, args);
      };
      return client;
    });
  };
  return () => {
    pool.connect = connect;
  };
}

describe('map routes reply only after the transaction has committed', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `commit-${s}`;
  let cookie;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenantSlug, ['yard']);
    cookie = await cookieFor(app.config, app.pool, {
      sub: `commit-mapper-${s}`,
      groupRights: { [tenantSlug]: ['view', 'map'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const base = () => `${app.base}/api/admin/t/${tenantSlug}/g/yard`;
  const headers = () => ({ cookie, origin: app.base });

  async function send(path, marker, init) {
    const restore = marker ? failCommitAfter(app.pool, marker) : () => {};
    try {
      return await fetch(`${base()}${path}`, {
        method: 'POST',
        ...init,
        headers: { ...headers(), ...init.headers },
      });
    } finally {
      restore();
    }
  }

  const importFile = (marker) => {
    const form = new FormData();
    const zip = writeZip([
      { name: 'manifest.json', data: JSON.stringify({ sigma_version: '1.0', graveyard_id: 'x' }) },
      { name: 'map.svg', data: SVG },
    ]);
    form.append('sigma_file', new Blob([zip]), 'map.sigma');
    return send('/import', marker, { body: form });
  };

  it('does not report an import that was rolled back', async () => {
    const failed = await importFile('map.import');
    assert.notEqual(failed.status, 200);
    assert.equal((await importFile()).status, 200);
  });

  it('does not send an export whose audit entry was rolled back', async () => {
    const init = { body: '{}', headers: { 'content-type': 'application/json' } };
    const failed = await send('/export', 'map.export', init);
    assert.equal(failed.status, 500);
    assert.doesNotMatch(failed.headers.get('content-type'), /sigma/);
    const ok = await send('/export', null, init);
    assert.equal(ok.status, 200);
    assert.ok((await ok.arrayBuffer()).byteLength > 0);
  });
});
