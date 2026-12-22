import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SIGMA = readFileSync(path.join(here, '..', 'fixtures', 'sigma', 'tileset-small.sigma'));

describe('uploading the same .sigma file again reuses the stored tileset', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenant = `reuse-${s}`;
  const graveyard = 'north';
  let cookie;
  const basePath = `/api/admin/t/${tenant}/g/${graveyard}`;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, tenant, [graveyard]);
    cookie = await cookieFor(app.config, app.pool, {
      sub: `mapper-${s}`,
      groupRights: { [tenant]: ['view', 'map'] },
    });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  async function upload() {
    const form = new FormData();
    form.append('file', new Blob([SIGMA]), 'background.sigma');
    const res = await fetch(`${app.base}${basePath}/tilesets`, {
      method: 'POST',
      headers: { cookie, origin: app.base },
      body: form,
    });
    const data = await res.json();
    return { status: res.status, id: data.tileset?.id, reused: data.reused };
  }

  it('the second upload of the same file returns the first tileset', async () => {
    const first = await upload();
    assert.equal(first.status, 201);
    assert.equal(first.reused, false);
    const second = await upload();
    assert.equal(second.status, 200);
    assert.equal(second.reused, true);
    assert.equal(second.id, first.id);
    const { rows } = await owner.query(
      'SELECT count(*)::int AS n FROM background_tilesets WHERE graveyard_id IS NOT NULL',
    );
    assert.ok(rows[0].n >= 1);
  });

  it('a tileset whose tile files are gone is not reused', async () => {
    const first = await upload();
    await owner.query(
      `UPDATE assets SET storage_key = 'missing/never-stored'
        WHERE id IN (SELECT (t->>'asset')::uuid FROM background_tilesets b, jsonb_array_elements(b.manifest->'tiles') t
                      WHERE b.id = $1)`,
      [first.id],
    );
    const again = await upload();
    assert.equal(again.status, 201);
    assert.equal(again.reused, false);
    assert.notEqual(again.id, first.id);
  });

  it('a tileset stored before hashes existed is never reused', async () => {
    const fresh = await upload();
    await owner.query('UPDATE background_tilesets SET source_sha256 = NULL WHERE id = $1', [
      fresh.id,
    ]);
    const again = await upload();
    assert.equal(again.status, 201);
    assert.equal(again.reused, false);
    assert.notEqual(again.id, fresh.id);
  });
});
