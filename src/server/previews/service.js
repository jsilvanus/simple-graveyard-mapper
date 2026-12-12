/**
 * Preview service: manage graveyard PNG previews in database.
 */

import { calculateSvgHash } from './pngGeneration.js';

/**
 * Find an existing preview for a graveyard.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<{ id: string, pngData: Buffer, widthPx: number, heightPx: number, status: string, svgHash: string } | null>}
 */
export async function findPreview(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT id, png_data, width_px, height_px, status, svg_hash
     FROM graveyard_previews
     WHERE graveyard_id = $1 AND status = 'ready'`,
    [graveyardId],
  );
  return rows[0] ?? null;
}

/**
 * Save a generated PNG preview to database.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} tenantId
 * @param {Object} data
 * @param {Buffer} data.pngBuffer
 * @param {number} data.widthPx
 * @param {number} data.heightPx
 * @param {number} data.fileSizeBytes
 * @param {number} data.generationMs
 * @param {string} data.svgContent - Full SVG content for hash calculation
 * @param {number} [data.baseVersionNo] - Map version number
 * @param {string} [data.generatedBy] - User sub or 'system'
 * @param {boolean} [data.isPublished] - true = permanent, false = ephemeral (default)
 * @returns {Promise<{ id: string }>}
 */
export async function savePreview(client, graveyardId, tenantId, data) {
  const {
    pngBuffer,
    widthPx,
    heightPx,
    fileSizeBytes,
    generationMs,
    svgContent,
    baseVersionNo,
    generatedBy = 'system',
    isPublished = false,
  } = data;

  const svgHash = calculateSvgHash(svgContent);

  // TTL: 1 hour for ephemeral preview, NULL (permanent) for published
  const expiresAt = isPublished ? null : new Date(Date.now() + 60 * 60 * 1000);

  const { rows } = await client.query(
    `INSERT INTO graveyard_previews
       (tenant_id, graveyard_id, png_data, width_px, height_px, file_size_bytes,
        generation_ms, base_version_no, svg_hash, generated_by, expires_at, is_published, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ready')
     ON CONFLICT (tenant_id, graveyard_id)
     DO UPDATE SET
       png_data = EXCLUDED.png_data,
       width_px = EXCLUDED.width_px,
       height_px = EXCLUDED.height_px,
       file_size_bytes = EXCLUDED.file_size_bytes,
       generation_ms = EXCLUDED.generation_ms,
       base_version_no = EXCLUDED.base_version_no,
       svg_hash = EXCLUDED.svg_hash,
       generated_by = EXCLUDED.generated_by,
       expires_at = EXCLUDED.expires_at,
       is_published = EXCLUDED.is_published,
       generated_at = now(),
       status = 'ready'
     RETURNING id`,
    [
      tenantId,
      graveyardId,
      pngBuffer,
      widthPx,
      heightPx,
      fileSizeBytes,
      generationMs,
      baseVersionNo,
      svgHash,
      generatedBy,
      expiresAt,
      isPublished,
    ],
  );

  return { id: rows[0].id };
}

/**
 * Check if a preview is stale (SVG has changed).
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} svgContent - Current SVG content
 * @returns {Promise<boolean>}
 */
export async function isPreviewStale(client, graveyardId, svgContent) {
  const preview = await findPreview(client, graveyardId);
  if (!preview) return true;

  const currentHash = calculateSvgHash(svgContent);
  return preview.svgHash !== currentHash;
}

/**
 * Mark a preview as stale (needs regeneration).
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<void>}
 */
export async function markPreviewStale(client, graveyardId) {
  await client.query(
    `UPDATE graveyard_previews
     SET status = 'stale'
     WHERE graveyard_id = $1 AND status = 'ready'`,
    [graveyardId],
  );
}

/**
 * Update preview generation status (for job tracking).
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} status - 'generating', 'ready', 'failed'
 * @param {string} [errorMessage] - Error details if status is 'failed'
 * @returns {Promise<void>}
 */
export async function updatePreviewStatus(client, graveyardId, status, errorMessage = null) {
  await client.query(
    `UPDATE graveyard_previews
     SET status = $2, error_message = $3
     WHERE graveyard_id = $1`,
    [graveyardId, status, errorMessage],
  );
}

/**
 * When a map is published, make its preview permanent (remove expiry).
 * If SVG hasn't changed from previous preview, reuse existing PNG.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} svgContent - New SVG content
 * @returns {Promise<{ promoted: boolean, reusingExisting: boolean }>}
 */
export async function promotePreviewToPermanent(client, graveyardId, svgContent) {
  const newHash = calculateSvgHash(svgContent);

  // Check if preview with same hash already exists
  const { rows } = await client.query(
    `SELECT id, is_published FROM graveyard_previews
     WHERE graveyard_id = $1 AND svg_hash = $2 AND status = 'ready'`,
    [graveyardId, newHash],
  );

  if (rows.length === 0) {
    // No preview yet, will be created as permanent
    return { promoted: false, reusingExisting: false };
  }

  const preview = rows[0];

  // If already permanent, nothing to do
  if (preview.is_published) {
    return { promoted: false, reusingExisting: true };
  }

  // Convert ephemeral to permanent
  await client.query(
    `UPDATE graveyard_previews
     SET is_published = true, expires_at = NULL
     WHERE id = $1`,
    [preview.id],
  );

  return { promoted: true, reusingExisting: true };
}

/**
 * Delete ephemeral previews older than 1 hour (called by retention job).
 * @param {import('pg').PoolClient} client
 * @returns {Promise<number>} Number of rows deleted
 */
export async function cleanupEphemeralPreviews(client) {
  const { rowCount } = await client.query(
    `DELETE FROM graveyard_previews
     WHERE is_published = false
       AND expires_at IS NOT NULL
       AND expires_at < now()`,
  );
  return rowCount;
}

/**
 * Delete failed previews older than 24 hours (cleanup).
 * @param {import('pg').PoolClient} client
 * @returns {Promise<number>}
 */
export async function cleanupFailedPreviews(client) {
  const { rowCount } = await client.query(
    `DELETE FROM graveyard_previews
     WHERE status = 'failed' AND generated_at < now() - interval '24 hours'`,
  );
  return rowCount;
}
