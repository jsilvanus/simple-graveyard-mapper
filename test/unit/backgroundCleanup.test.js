import assert from 'node:assert/strict';
import test from 'node:test';
import { removeMissingBackgroundRefs } from '../../src/server/maps/backgroundCleanup.js';
import { parse } from '../../src/shared/svg/index.js';

const A_OK = '11111111-1111-1111-1111-111111111111';
const A_GONE = '22222222-2222-2222-2222-222222222222';
const T_OK = '33333333-3333-3333-3333-333333333333';
const T_GONE = '44444444-4444-4444-4444-444444444444';
const T_HALF = '55555555-5555-5555-5555-555555555555';
const TILE_OK = '66666666-6666-6666-6666-666666666666';
const TILE_GONE = '77777777-7777-7777-7777-777777777777';
const V_BAD = '88888888-8888-8888-8888-888888888888';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1" viewBox="0 0 1000 1000">
  <g data-layer="background">
    <g id="bg-a-ok" data-asset="${A_OK}" data-name="ok" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>
    <g id="bg-a-gone" data-asset="${A_GONE}" data-name="gone" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>
    <g id="bg-t-ok" data-tileset="${T_OK}" data-name="tiles" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>
    <g id="bg-t-gone" data-tileset="${T_GONE}" data-name="gone tiles" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>
    <g id="bg-t-half" data-tileset="${T_HALF}" data-name="half tiles" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>
  </g>
  <g data-layer="sections"><g id="sec-1" data-kind="section" data-section="A"/></g>
  <g data-layer="graves"><g id="grave-1" data-kind="grave" data-section="A" data-line="1" data-start="1"/></g>
</svg>`;

const KEY_OK = 'tenant/graveyard/ok';
const KEY_TILE_GONE = 'tenant/graveyard/tile-gone';

function makeFakes({ svg = SVG, storageThrows = false, history = {} } = {}) {
  const writes = [];
  const assets = new Map([
    [A_OK, { storage_key: KEY_OK }],
    [A_GONE, { storage_key: 'tenant/graveyard/a-gone' }],
    [TILE_OK, { storage_key: KEY_OK }],
    [TILE_GONE, { storage_key: KEY_TILE_GONE }],
  ]);
  const tilesets = new Map([
    [T_OK, { manifest: { tiles: [{ asset: TILE_OK }] } }],
    [T_GONE, { manifest: { tiles: [{ asset: TILE_GONE }] } }],
    [T_HALF, { manifest: { tiles: [{ asset: TILE_OK }, { asset: TILE_GONE }] } }],
  ]);
  const present = new Set([KEY_OK]);
  const storage = {
    async head(key) {
      if (storageThrows) throw new Error('connect ETIMEDOUT');
      return present.has(key) ? { mime: 'image/png', bytes: 1 } : null;
    },
  };
  const state = { svg, lock_version: 3 };

  const client = {
    async query(sql, params = []) {
      if (sql.includes('UPDATE map_working_copies')) {
        state.svg = params[1];
        state.lock_version += 1;
        writes.push(params[1]);
        return { rows: [{ lock_version: state.lock_version, base_version_no: null }] };
      }
      if (sql.includes('FROM map_working_copies')) {
        if (state.svg === null) return { rows: [] };
        return {
          rows: [
            {
              svg: state.svg,
              lock_version: state.lock_version,
              base_version_no: null,
              updated_by: 'u',
              updated_at: new Date(),
            },
          ],
        };
      }
      if (sql.includes('FROM assets')) {
        const row = assets.get(params[0]);
        return { rows: row ? [{ storage_key: row.storage_key }] : [] };
      }
      if (sql.includes('FROM background_tilesets')) {
        const row = tilesets.get(params[0]);
        return { rows: row ? [{ manifest: row.manifest }] : [] };
      }
      if (sql.includes('FROM map_versions')) return { rows: history.versions ?? [] };
      if (sql.includes('FROM map_drafts')) return { rows: history.drafts ?? [] };
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return { client, storage, writes, state };
}

function bgIds(svgText) {
  const doc = parse(svgText);
  const layer = [...doc.documentElement.childNodes].find(
    (n) => n.nodeType === 1 && n.getAttribute('data-layer') === 'background',
  );
  return [...layer.childNodes].filter((n) => n.nodeType === 1).map((n) => n.getAttribute('id'));
}

function layerElements(svgText, name) {
  const doc = parse(svgText);
  const layer = [...doc.documentElement.childNodes].find(
    (n) => n.nodeType === 1 && n.getAttribute('data-layer') === name,
  );
  const out = [];
  for (const el of [...layer.getElementsByTagName('g')]) {
    const attrs = {};
    for (let i = 0; i < el.attributes.length; i += 1) {
      attrs[el.attributes[i].name] = el.attributes[i].value;
    }
    out.push(attrs);
  }
  return out;
}

test('removes only background references whose files are clearly gone', async () => {
  const { client, storage, writes, state } = makeFakes();
  const result = await removeMissingBackgroundRefs(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    storage,
  });

  assert.deepEqual(bgIds(state.svg), ['bg-a-ok', 'bg-t-ok']);
  assert.equal(writes.length, 1);
  assert.equal(result.lock_version, 4);
  assert.deepEqual(
    result.removed.map((r) => `${r.kind}:${r.id}`),
    [`asset:${A_GONE}`, `tileset:${T_GONE}`, `tileset:${T_HALF}`],
  );
});

test('never changes sections or graves', async () => {
  const { client, storage, state } = makeFakes();
  const before = { sections: layerElements(SVG, 'sections'), graves: layerElements(SVG, 'graves') };
  assert.equal(before.graves.length, 1);
  await removeMissingBackgroundRefs(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    storage,
  });
  assert.deepEqual(layerElements(state.svg, 'sections'), before.sections);
  assert.deepEqual(layerElements(state.svg, 'graves'), before.graves);
});

test('a storage error aborts without writing anything', async () => {
  const { client, storage, writes } = makeFakes({ storageThrows: true });
  await assert.rejects(
    removeMissingBackgroundRefs(client, { tenantId: 't', graveyardId: 'g', userSub: 'u', storage }),
    /ETIMEDOUT/,
  );
  assert.equal(writes.length, 0);
});

test('nothing to do when every reference still resolves', async () => {
  const svg = SVG.replace(`data-asset="${A_GONE}"`, `data-asset="${A_OK}"`)
    .replace(`data-tileset="${T_GONE}"`, `data-tileset="${T_OK}"`)
    .replace(`data-tileset="${T_HALF}"`, `data-tileset="${T_OK}"`);
  const { client, storage, writes } = makeFakes({ svg });
  const result = await removeMissingBackgroundRefs(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    storage,
  });
  assert.equal(result.removed.length, 0);
  assert.equal(writes.length, 0);
});

test('a legacy layer reference is cleared from the layer element', async () => {
  const legacy = `<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1" viewBox="0 0 1000 1000">
  <g data-layer="background" data-asset="${A_GONE}" data-tileset="${T_GONE}" data-dx="0" data-dy="0" data-scale="1" data-opacity="1" data-visible-default="true"/>
  <g data-layer="sections"/>
</svg>`;
  const { client, storage, state } = makeFakes({ svg: legacy });
  const result = await removeMissingBackgroundRefs(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    storage,
  });
  assert.equal(result.removed.length, 2);
  assert.ok(!state.svg.includes(A_GONE));
  assert.ok(!state.svg.includes(T_GONE));
});

test('published versions and drafts are reported, not changed', async () => {
  const oldSvg = `<svg xmlns="http://www.w3.org/2000/svg" data-sigma-schema="1" viewBox="0 0 1000 1000">
  <g data-layer="background"><g id="x" data-asset="${V_BAD}"/></g></svg>`;
  const { client, storage, writes } = makeFakes({
    history: {
      versions: [{ no: 2, svg: oldSvg }],
      drafts: [{ no: 5, svg: SVG }],
    },
  });
  const result = await removeMissingBackgroundRefs(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    storage,
  });
  assert.deepEqual(result.historyMissing.versions, [2]);
  assert.deepEqual(result.historyMissing.drafts, [5]);
  assert.equal(writes.length, 1, 'only the working copy is written');
});

test('no working copy means nothing to clean', async () => {
  const { client, storage, writes } = makeFakes({ svg: null });
  const result = await removeMissingBackgroundRefs(client, {
    tenantId: 't',
    graveyardId: 'g',
    userSub: 'u',
    storage,
  });
  assert.equal(result.removed.length, 0);
  assert.equal(writes.length, 0);
});
