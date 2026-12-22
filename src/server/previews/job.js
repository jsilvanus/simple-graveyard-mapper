/**
 * PNG preview generation job: render a map to a grayscale PNG for public display.
 *
 * Rendering uses sharp (see renderer.js), not a browser. The database is read
 * in a short transaction, the picture is rendered with no connection held, and
 * the result is saved in another short transaction.
 *
 * Callers:
 * 1. After a publish: scheduled with schedulePreview, after the publish has
 *    committed, so publishing never waits for it.
 * 2. The "generate preview" endpoint and the command line job.
 * 3. A maintenance task (regeneratePreviews).
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderPreview, planPreview } from './renderer.js';
import {
  savePreview,
  updatePreviewStatus,
  markPreviewStale,
  promotePreviewToPermanent,
} from './service.js';
import { findWorking, findVersion, listVersions } from '../maps/service.js';
import { withTenant } from '../db/withTenant.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Background tilesets and the storage keys of their tiles, read in the transaction.
 * @returns {Promise<{ backgrounds: Array<{ dx: number, dy: number, scale: number, tiles: any[] }>, keys: Map<string, string> }>}
 */
async function loadBackgroundSources(client, graveyardId, placements) {
  const ids = [...new Set(placements.map((p) => p.tileset).filter(Boolean))].filter((id) =>
    UUID.test(id),
  );
  const assetIds = [...new Set(placements.map((p) => p.asset).filter(Boolean))].filter((id) =>
    UUID.test(id),
  );
  if (ids.length === 0 && assetIds.length === 0) return { backgrounds: [], keys: new Map() };
  const { rows: sets } = await client.query(
    'SELECT id, manifest FROM background_tilesets WHERE graveyard_id = $1 AND id = ANY($2::uuid[])',
    [graveyardId, ids],
  );
  const manifests = new Map(sets.map((row) => [row.id, row.manifest]));
  const tileIds = [
    ...new Set(sets.flatMap((row) => (row.manifest?.tiles ?? []).map((tile) => tile.asset))),
  ].filter((id) => typeof id === 'string' && UUID.test(id));
  const allIds = [...new Set([...tileIds, ...assetIds])];
  const keys = new Map();
  const sizes = new Map();
  if (allIds.length > 0) {
    const { rows: assets } = await client.query(
      'SELECT id, storage_key, width, height FROM assets WHERE graveyard_id = $1 AND id = ANY($2::uuid[])',
      [graveyardId, allIds],
    );
    for (const row of assets) {
      keys.set(row.id, row.storage_key);
      sizes.set(row.id, { width: row.width, height: row.height });
    }
  }
  const backgrounds = [];
  for (const p of placements) {
    if (p.asset) {
      // One picture covering its whole area.
      const size = sizes.get(p.asset);
      if (!size || !size.width || !size.height) continue;
      backgrounds.push({
        dx: p.dx,
        dy: p.dy,
        scale: p.scale,
        tiles: [{ x: 0, y: 0, width: size.width, height: size.height, asset: p.asset }],
      });
      continue;
    }
    const manifest = manifests.get(p.tileset);
    if (!manifest) continue; // a reference to a missing tileset is skipped, not fatal
    backgrounds.push({ dx: p.dx, dy: p.dy, scale: p.scale, tiles: manifest.tiles ?? [] });
  }
  return { backgrounds, keys };
}

/**
 * Generate and save the PNG preview for a graveyard.
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenantId
 * @param {string} graveyardId
 * @param {Object} options
 * @param {{ get: (key: string) => Promise<{ body: Buffer } | null> }} options.storage tile storage
 * @param {string} [options.version] - 'working' (default) or 'published' (latest)
 * @param {boolean} [options.force]
 * @param {boolean} [options.isPublished]
 * @param {string} [options.generatedBy]
 */
export async function generatePreview(pool, tenantId, graveyardId, options = {}) {
  const {
    version = 'working',
    force = false,
    isPublished = false,
    generatedBy = 'system',
    storage,
  } = options;
  if (!storage) throw new Error('generatePreview needs the tile storage');

  // 1. Read the map and the tileset references in one short transaction.
  const loaded = await withTenant(pool, tenantId, async (client) => {
    if (!force) {
      try {
        await updatePreviewStatus(client, graveyardId, 'generating');
      } catch {
        // Table may not exist yet
      }
    }
    let mapData;
    if (version === 'published') {
      const versions = await listVersions(client, graveyardId);
      if (versions.length === 0) {
        throw new Error(`No published versions found for graveyard ${graveyardId}`);
      }
      mapData = await findVersion(client, graveyardId, versions[0].version_no);
    } else {
      mapData = await findWorking(client, graveyardId);
    }
    if (!mapData) throw new Error(`No ${version} map found for graveyard ${graveyardId}`);
    const { placements } = planPreview(mapData.svg);
    const sources = await loadBackgroundSources(client, graveyardId, placements);
    return { mapData, ...sources };
  });

  // 2. Render with no database connection held.
  const readTile = async (assetId) => {
    const key = loaded.keys.get(assetId);
    if (!key) return null;
    const object = await storage.get(key);
    return object?.body ?? null;
  };

  try {
    const result = await renderPreview({
      svgContent: loaded.mapData.svg,
      backgrounds: loaded.backgrounds,
      readTile,
      width: 1600,
      height: 1200,
    });

    // 3. Save in a short transaction.
    await withTenant(pool, tenantId, (client) =>
      savePreview(client, graveyardId, tenantId, {
        ...result,
        svgContent: loaded.mapData.svg,
        baseVersionNo: loaded.mapData.base_version_no,
        generatedBy,
        isPublished,
      }),
    );

    return {
      id: graveyardId,
      fileSizeBytes: result.fileSizeBytes,
      generationMs: result.generationMs,
      missingTiles: result.missingTiles,
      status: 'ready',
    };
  } catch (error) {
    await withTenant(pool, tenantId, (client) =>
      updatePreviewStatus(client, graveyardId, 'failed', error.message),
    ).catch(() => {});
    throw error;
  }
}

/** Previews are rendered one at a time, so memory use stays bounded. */
let previewQueue = Promise.resolve();

/**
 * Runs a preview job after the current ones. Never rejects: a failure is logged,
 * and the version is left without a preview.
 *
 * @param {() => Promise<unknown>} task
 * @param {{ warn: (obj: object, msg: string) => void } | undefined} log
 * @param {string} label for the log
 * @returns {Promise<void>}
 */
export function schedulePreview(task, log, label) {
  previewQueue = previewQueue
    .then(() => task())
    .then(
      () => {},
      (err) => log?.warn({ err, label }, 'preview generation failed; the version has no preview'),
    );
  return previewQueue;
}

/**
 * Regenerate previews for a batch of graveyards (maintenance task).
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenantId
 * @param {string[]} graveyardIds
 * @param {Object} options must include storage
 * @returns {Promise<{ successful: number, failed: number, errors: Record<string, string> }>}
 */
export async function regeneratePreviews(pool, tenantId, graveyardIds, options = {}) {
  const results = { successful: 0, failed: 0, errors: {} };
  for (const graveyardId of graveyardIds) {
    try {
      await generatePreview(pool, tenantId, graveyardId, { force: true, ...options });
      results.successful++;
    } catch (error) {
      results.failed++;
      results.errors[graveyardId] = error.message;
    }
  }
  return results;
}

/**
 * Invalidate preview when map is published (must regenerate).
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 */
export async function invalidatePreview(client, graveyardId) {
  try {
    await markPreviewStale(client, graveyardId);
  } catch {
    // Table may not exist; ignore
  }
}

export { promotePreviewToPermanent };

// Command line: npm run job:preview-gen -- <tenant-id> <graveyard-id>
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { loadConfig } = await import('../config.js');
  const { createPool } = await import('../db/pool.js');
  const { createStorage } = await import('../storage/index.js');

  const tenantId = process.argv[2];
  const graveyardId = process.argv[3];

  if (!tenantId || !graveyardId) {
    console.error('Usage: npm run job:preview-gen -- <tenant-id> <graveyard-id>');
    process.exit(1);
  }

  const config = loadConfig();
  const pool = createPool(config);
  const storage = createStorage(config.storage);

  try {
    const result = await generatePreview(pool, tenantId, graveyardId, { force: true, storage });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('Preview generation failed:', error.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}
