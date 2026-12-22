/**
 * Removes background tilesets that no map uses any more.
 *
 * A tileset is kept when any of these still names it:
 *  - the working copy,
 *  - a draft,
 *  - a published version (versions are never pruned, so a version keeps its tilesets),
 *  - the edit log, for an edit made within the grace period.
 * A tileset is also kept while it is younger than the grace period.
 *
 * A dry run (the default) only lists the candidates. An applied run deletes them
 * inside the working-copy lock, which saves take too, and re-checks every
 * reference under that lock. A tile file is deleted only after the commit, and only
 * when no other asset row still uses the same storage key.
 */

import { record } from '../audit/audit.js';
import { withTenant } from '../db/withTenant.js';

export const DEFAULT_GRACE_DAYS = 30;

/** Tileset ids named by the working copy, the drafts and the versions of a graveyard. */
async function referencedBySvg(client, graveyardId) {
  const used = new Set();
  const { rows } = await client.query(
    `SELECT svg FROM map_working_copies WHERE graveyard_id = $1
     UNION ALL SELECT svg FROM map_drafts WHERE graveyard_id = $1
     UNION ALL SELECT svg FROM map_versions WHERE graveyard_id = $1`,
    [graveyardId],
  );
  for (const row of rows) {
    for (const match of row.svg.matchAll(/data-tileset="([^"]+)"/g)) used.add(match[1]);
  }
  return used;
}

/** Tileset ids named by the edit log within the grace period. */
async function referencedByRecentEdits(client, graveyardId, graceDays) {
  const { rows } = await client.query(
    `SELECT DISTINCT COALESCE(new_attributes->>'data-tileset', old_attributes->>'data-tileset') AS tileset
       FROM graveyard_edit_log
      WHERE graveyard_id = $1
        AND created_at >= now() - ($2 || ' days')::interval
        AND (new_attributes ? 'data-tileset' OR old_attributes ? 'data-tileset')`,
    [graveyardId, String(graceDays)],
  );
  return new Set(rows.map((row) => row.tileset).filter(Boolean));
}

/**
 * Tilesets of the graveyard that may be removed, with the tile assets they own.
 * Must run in a transaction with tenant context set.
 *
 * @returns {Promise<Array<{ id: string, name: string, created_at: Date, tileAssets: string[] }>>}
 */
export async function findUnusedTilesets(
  client,
  graveyardId,
  { graceDays = DEFAULT_GRACE_DAYS } = {},
) {
  const { rows: sets } = await client.query(
    `SELECT id, name, created_at, manifest FROM background_tilesets
      WHERE graveyard_id = $1
        AND created_at < now() - ($2 || ' days')::interval
      ORDER BY created_at`,
    [graveyardId, String(graceDays)],
  );
  if (sets.length === 0) return [];
  const usedBySvg = await referencedBySvg(client, graveyardId);
  const usedByEdits = await referencedByRecentEdits(client, graveyardId, graceDays);
  return sets
    .filter((row) => !usedBySvg.has(row.id) && !usedByEdits.has(row.id))
    .map((row) => ({
      id: row.id,
      name: row.name,
      created_at: row.created_at,
      tileAssets: (row.manifest?.tiles ?? []).map((tile) => tile.asset),
    }));
}

/**
 * Lists, or with `apply`, removes the unused tilesets of one graveyard.
 *
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, graveyardId: string, actorSub: string,
 *   storage?: { delete: (key: string) => Promise<unknown> }, apply?: boolean, graceDays?: number }} input
 */
export async function cleanUpUnusedTilesets(pool, input) {
  const {
    tenantId,
    graveyardId,
    actorSub,
    storage,
    apply = false,
    graceDays = DEFAULT_GRACE_DAYS,
  } = input;
  if (apply && !storage) throw new Error('applying the cleanup needs the storage');

  const outcome = await withTenant(pool, tenantId, async (client) => {
    if (apply) {
      // The same lock the saves take: nothing can add a reference while this runs.
      await client.query('SELECT 1 FROM map_working_copies WHERE graveyard_id = $1 FOR UPDATE', [
        graveyardId,
      ]);
    }
    const candidates = await findUnusedTilesets(client, graveyardId, { graceDays });
    if (!apply || candidates.length === 0) {
      return { candidates, removedTilesets: [], storageKeys: [] };
    }

    const removedIds = candidates.map((c) => c.id);
    await client.query(
      'DELETE FROM background_tilesets WHERE graveyard_id = $1 AND id = ANY($2::uuid[])',
      [graveyardId, removedIds],
    );

    // Tile assets that no remaining tileset of this graveyard lists are orphans.
    const { rows: remaining } = await client.query(
      'SELECT manifest FROM background_tilesets WHERE graveyard_id = $1',
      [graveyardId],
    );
    const stillListed = new Set(
      remaining.flatMap((row) => (row.manifest?.tiles ?? []).map((t) => t.asset)),
    );
    const candidateAssets = [...new Set(candidates.flatMap((c) => c.tileAssets))];
    const orphanAssets = candidateAssets.filter((id) => !stillListed.has(id));

    const storageKeys = [];
    if (orphanAssets.length > 0) {
      const { rows: assets } = await client.query(
        `SELECT id, storage_key FROM assets
          WHERE graveyard_id = $1 AND kind = 'tile' AND id = ANY($2::uuid[])`,
        [graveyardId, orphanAssets],
      );
      const orphanIds = assets.map((a) => a.id);
      await client.query('DELETE FROM assets WHERE graveyard_id = $1 AND id = ANY($2::uuid[])', [
        graveyardId,
        orphanIds,
      ]);
      for (const asset of assets) {
        // Storage keys are shared by identical files; keep a file another row still uses.
        const { rows: users } = await client.query(
          'SELECT 1 FROM assets WHERE storage_key = $1 LIMIT 1',
          [asset.storage_key],
        );
        if (users.length === 0) storageKeys.push(asset.storage_key);
      }
    }

    await record(client, {
      tenantId,
      graveyardId,
      actorSub,
      action: 'tileset.cleanup',
      target: graveyardId,
      after: {
        removed: candidates.map((c) => ({ id: c.id, name: c.name, created_at: c.created_at })),
        tile_assets_removed: orphanAssets.length,
        grace_days: graceDays,
      },
    });
    return { candidates, removedTilesets: removedIds, storageKeys };
  });

  // Files go only after the commit, so a failed run never loses a file a map still needs.
  const deletedFiles = [];
  if (apply && storage) {
    for (const key of outcome.storageKeys) {
      try {
        await storage.delete(key);
        deletedFiles.push(key);
      } catch (err) {
        // The rows are gone; a file that could not be removed is only wasted space.
        console.warn(`tileset cleanup: could not delete ${key}: ${err.message}`);
      }
    }
  }

  return {
    applied: apply,
    graveyardId,
    graceDays,
    candidates: outcome.candidates.map((c) => ({
      id: c.id,
      name: c.name,
      created_at: c.created_at,
      tile_count: c.tileAssets.length,
    })),
    removedTilesets: outcome.removedTilesets,
    deletedFiles: deletedFiles.length,
  };
}
