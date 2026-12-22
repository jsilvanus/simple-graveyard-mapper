import { parse, serialize } from '../../shared/svg/index.js';
import { attr, childElements } from '../../shared/svg/xml.js';
import { prepareSvg } from './documents.js';
import { writeWorking } from './service.js';
import { referencedAssetIds, referencedTilesetIds } from './assets.js';

/**
 * Removes background references (single assets and tilesets) from the working
 * copy when their files are gone from storage, so the editor stops asking for
 * them. Runs after a new tileset is uploaded.
 *
 * Safety rules:
 * - Only the `background` layer is changed. Sections, rows, graves and every
 *   other layer are never touched.
 * - A file counts as missing only when storage answers `null` (not found) or
 *   the database has no asset row for it. Any other storage error (timeout,
 *   access denied, outage) throws, and nothing is written.
 * - Published versions and drafts are never changed. They are only scanned and
 *   reported, so the caller can tell the owner which of them still point at
 *   missing files.
 *
 * @param {import('pg').PoolClient} client transaction with tenant context set
 * @param {{ tenantId: string, graveyardId: string, userSub: string,
 *   storage: { head: (key: string) => Promise<unknown> } }} input
 * @returns {Promise<{ removed: Array<{ kind: 'asset' | 'tileset', id: string, from: 'item' | 'layer' }>,
 *   lock_version: number | null,
 *   historyMissing: { versions: number[], drafts: number[] } }>}
 */
export async function removeMissingBackgroundRefs(
  client,
  { tenantId, graveyardId, userSub, storage },
) {
  const checker = createMissingChecker(client, storage, graveyardId);

  const { rows } = await client.query(
    'SELECT svg, lock_version FROM map_working_copies WHERE graveyard_id = $1 FOR UPDATE',
    [graveyardId],
  );
  const working = rows[0] ?? null;
  const removed = [];
  let lockVersion = null;

  if (working) {
    const doc = parse(working.svg);
    for (const layerEl of childElements(doc.documentElement)) {
      if (attr(layerEl, 'data-layer') !== 'background') continue;

      const items = childElements(layerEl).filter((el) => el.nodeName === 'g');
      if (items.length > 0) {
        for (const item of items) {
          const refs = await missingRefs(item, checker);
          if (refs.length === 0) continue;
          layerEl.removeChild(item);
          for (const ref of refs) removed.push({ kind: ref.kind, id: ref.id, from: 'item' });
        }
      } else {
        // A legacy layer carries its reference on the layer element itself.
        for (const ref of await missingRefs(layerEl, checker)) {
          layerEl.removeAttribute(ref.attr);
          removed.push({ kind: ref.kind, id: ref.id, from: 'layer' });
        }
      }
    }

    if (removed.length > 0) {
      const { text } = prepareSvg(serialize(doc));
      const written = await writeWorking(client, {
        tenantId,
        graveyardId,
        userSub,
        svg: text,
        expectedLock: working.lock_version,
      });
      lockVersion = written.lock_version;
    }
  }

  const historyMissing = await scanHistory(client, checker, graveyardId);
  return { removed, lock_version: lockVersion, historyMissing };
}

/**
 * Every missing reference on an element (its asset and/or its tileset).
 * @param {any} el
 * @param {ReturnType<typeof createMissingChecker>} checker
 * @returns {Promise<Array<{ kind: 'asset' | 'tileset', id: string, attr: string }>>}
 */
async function missingRefs(el, checker) {
  const refs = [];
  const asset = attr(el, 'data-asset');
  if (asset && (await checker.assetMissing(asset))) {
    refs.push({ kind: 'asset', id: asset, attr: 'data-asset' });
  }
  const tileset = attr(el, 'data-tileset');
  if (tileset && (await checker.tilesetMissing(tileset))) {
    refs.push({ kind: 'tileset', id: tileset, attr: 'data-tileset' });
  }
  return refs;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per-call memo of which assets and tilesets have no file in storage. Each id
 * is checked once. Storage errors other than "not found" propagate.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ head: (key: string) => Promise<unknown> }} storage
 * @param {string} graveyardId
 */
function createMissingChecker(client, storage, graveyardId) {
  const assets = new Map();
  const tilesets = new Map();

  async function assetMissing(id) {
    if (!UUID.test(id)) return true;
    if (assets.has(id)) return assets.get(id);
    const { rows } = await client.query(
      'SELECT storage_key FROM assets WHERE id = $1 AND graveyard_id = $2',
      [id, graveyardId],
    );
    let missing = true;
    if (rows[0]) {
      // `head` resolves to null only when the object is not there.
      const found = await storage.head(rows[0].storage_key);
      missing = found === null;
    }
    assets.set(id, missing);
    return missing;
  }

  async function tilesetMissing(id) {
    if (!UUID.test(id)) return true;
    if (tilesets.has(id)) return tilesets.get(id);
    const { rows } = await client.query(
      'SELECT manifest FROM background_tilesets WHERE id = $1 AND graveyard_id = $2',
      [id, graveyardId],
    );
    let missing = true;
    if (rows[0]) {
      missing = false;
      for (const tile of rows[0].manifest?.tiles ?? []) {
        if (await assetMissing(String(tile.asset))) {
          missing = true;
          break;
        }
      }
    }
    tilesets.set(id, missing);
    return missing;
  }

  return { assetMissing, tilesetMissing };
}

/**
 * Read-only scan of published versions and drafts. Returns the numbers of the
 * ones that point at a missing asset or tileset.
 */
async function scanHistory(client, checker, graveyardId) {
  const out = { versions: [], drafts: [] };
  const sources = [
    {
      sql: 'SELECT version_no AS no, svg FROM map_versions WHERE graveyard_id = $1',
      key: 'versions',
    },
    { sql: 'SELECT draft_no AS no, svg FROM map_drafts WHERE graveyard_id = $1', key: 'drafts' },
  ];
  for (const { sql, key } of sources) {
    const { rows } = await client.query(sql, [graveyardId]);
    for (const row of rows) {
      let assetIds;
      let tilesetIds;
      try {
        assetIds = referencedAssetIds(row.svg);
        tilesetIds = referencedTilesetIds(row.svg);
      } catch {
        continue; // unreadable old document: nothing to report from it
      }
      let broken = false;
      for (const id of assetIds) {
        if (await checker.assetMissing(id)) broken = true;
      }
      for (const id of tilesetIds) {
        if (await checker.tilesetMissing(id)) broken = true;
      }
      if (broken) out[key].push(row.no);
    }
  }
  return out;
}
