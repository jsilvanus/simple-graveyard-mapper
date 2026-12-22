import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';
import { createStorage } from '../../src/server/storage/index.js';
import { cleanUpUnusedTilesets } from '../../src/server/maps/tilesetCleanup.js';
import { runUnusedTilesetCleanup } from '../../src/server/jobs/retention.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SIGMA = readFileSync(path.join(here, '..', 'fixtures', 'sigma', 'tileset-small.sigma'));

describe('removing unused background tilesets', () => {
  let app;
  let owner;
  let storage;
  const s = suffix();
  const tenant = `cleanup-${s}`;
  const graveyard = 'north';
  let cookie;
  let tenantId;
  let graveyardId;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    storage = createStorage(app.config.storage);
    await makeTenant(app.pool, tenant, [graveyard]);
    cookie = await cookieFor(app.config, app.pool, {
      sub: `mapper-${s}`,
      groupRights: { [tenant]: ['view', 'map'] },
    });
    const { rows } = await owner.query(
      `SELECT t.id AS tenant_id, g.id AS graveyard_id FROM graveyards g
         JOIN tenants t ON t.id = g.tenant_id
        WHERE t.slug = $1 AND g.slug = $2`,
      [tenant, graveyard],
    );
    tenantId = rows[0].tenant_id;
    graveyardId = rows[0].graveyard_id;
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  async function upload() {
    const form = new FormData();
    form.append('file', new Blob([SIGMA]), 'background.sigma');
    const res = await fetch(`${app.base}/api/admin/t/${tenant}/g/${graveyard}/tilesets`, {
      method: 'POST',
      headers: { cookie, origin: app.base },
      body: form,
    });
    // 200 when identical content was stored before (reused), 201 when new.
    assert.ok([200, 201].includes(res.status), `upload status ${res.status}`);
    return (await res.json()).tileset.id;
  }

  /** A copy of a tileset row (same manifest, same tile assets), created `days` ago. */
  async function copyTileset(fromId, days, name) {
    const { rows } = await owner.query(
      `INSERT INTO background_tilesets
         (tenant_id, graveyard_id, name, width, height, manifest, created_by, created_at)
       SELECT tenant_id, graveyard_id, $2, width, height, manifest, 'test',
              now() - ($3 || ' days')::interval
         FROM background_tilesets WHERE id = $1
       RETURNING id`,
      [fromId, name, String(days)],
    );
    return rows[0].id;
  }

  async function editLog(seq, tilesetId) {
    await owner.query(
      `INSERT INTO graveyard_edit_log
         (tenant_id, graveyard_id, version_number, edit_sequence, user_id, operation,
          element_id, element_type, new_attributes)
       VALUES ($1, $2, 1, $3, 'mapper', 'create', $4, 'g', $5::jsonb)`,
      [tenantId, graveyardId, seq, `bg-${seq}`, JSON.stringify({ 'data-tileset': tilesetId })],
    );
  }

  async function exists(id) {
    const { rows } = await owner.query('SELECT 1 FROM background_tilesets WHERE id = $1', [id]);
    return rows.length === 1;
  }

  it('lists old unused tilesets, keeps young and recently edited ones, and removes only on apply', async () => {
    const young = await upload();
    const old = await copyTileset(young, 40, 'old');
    const oldCopy = await copyTileset(young, 40, 'old copy');
    const editedCopy = await copyTileset(young, 40, 'edited copy');
    await editLog(1, editedCopy);

    const dry = await cleanUpUnusedTilesets(app.pool, { tenantId, graveyardId, actorSub: 'test' });
    const listed = dry.candidates.map((c) => c.id);
    assert.equal(dry.applied, false);
    assert.ok(listed.includes(old), 'the old tileset is listed');
    assert.ok(listed.includes(oldCopy), 'the old copy is listed');
    assert.ok(!listed.includes(young), 'a young tileset is not listed');
    assert.ok(!listed.includes(editedCopy), 'a tileset named by a recent edit is not listed');
    assert.ok(await exists(old), 'a dry run deletes nothing');

    const applied = await cleanUpUnusedTilesets(app.pool, {
      tenantId,
      graveyardId,
      actorSub: 'test',
      storage,
      apply: true,
    });
    assert.equal(applied.applied, true);
    assert.equal(await exists(old), false);
    assert.equal(await exists(oldCopy), false);
    assert.equal(await exists(young), true);
    assert.equal(await exists(editedCopy), true);
  });

  it('keeps tile assets that a remaining tileset still lists', async () => {
    const base = await upload();
    const { rows } = await owner.query('SELECT manifest FROM background_tilesets WHERE id = $1', [
      base,
    ]);
    const tileAssets = rows[0].manifest.tiles.map((t) => t.asset);
    const kept = await copyTileset(base, 40, 'kept');
    const sharer = await copyTileset(base, 40, 'sharer');
    // `sharer` is named by a recent edit, so only `kept` is removed.
    // Both share the same tile assets, so those assets must survive.
    await editLog(2, sharer);

    await cleanUpUnusedTilesets(app.pool, {
      tenantId,
      graveyardId,
      actorSub: 'test',
      storage,
      apply: true,
    });
    assert.equal(await exists(kept), false);
    assert.equal(await exists(sharer), true);
    const { rows: stillThere } = await owner.query(
      'SELECT count(*)::int AS n FROM assets WHERE id = ANY($1::uuid[])',
      [tileAssets],
    );
    assert.equal(
      stillThere[0].n,
      tileAssets.length,
      'tile assets still listed by the kept tileset survive',
    );
  });

  it('the daily job lists in list mode and removes only in remove mode', async () => {
    const old = await copyTileset(await upload(), 40, 'daily');
    const listed = await runUnusedTilesetCleanup(app.pool, { mode: 'list', storage });
    assert.equal(listed.mode, 'list');
    assert.equal(await exists(old), true, 'list mode keeps the tileset');
    assert.ok(listed.candidates >= 1);

    const off = await runUnusedTilesetCleanup(app.pool, { mode: 'off', storage });
    assert.equal(off.graveyards, 0, 'off mode does not look at any graveyard');
    assert.equal(await exists(old), true);

    const removed = await runUnusedTilesetCleanup(app.pool, { mode: 'remove', storage });
    assert.ok(removed.removed >= 1);
    assert.equal(await exists(old), false, 'remove mode deletes the unused tileset');
  });
});
