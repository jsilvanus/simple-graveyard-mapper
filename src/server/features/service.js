/**
 * Features (buildings, trees, statues, paths, areas) and their photos. The
 * geometry lives in the SVG; these rows hold the text, link, validity and
 * photos. Every function runs inside a tenant transaction (withTenant).
 */
import { index } from '../../shared/svg/index.js';
import { HttpError } from '../middleware/errors.js';
import { inspectStored } from '../maps/documents.js';

const FEATURE_COLUMNS = `id, kind, name, description, url, temporary,
  valid_from::text AS valid_from, valid_to::text AS valid_to`;

/** Today's date in Finnish time, as YYYY-MM-DD. */
export function finnishToday(now = new Date()) {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
}

/**
 * Whether a feature may be shown today. Permanent features always are;
 * temporary ones only within their validity window.
 *
 * @param {{ temporary: boolean, valid_from: string | null, valid_to: string | null }} feature
 * @param {string} [today]
 */
export function isVisibleOn(feature, today = finnishToday()) {
  if (!feature.temporary) return true;
  if (feature.valid_from && today < feature.valid_from) return false;
  if (feature.valid_to && today > feature.valid_to) return false;
  return true;
}

/** @param {string} svgText @returns {Set<string>} feature ids drawn in an SVG */
export function featureIdsInSvg(svgText) {
  const { doc } = inspectStored(svgText);
  const ids = new Set();
  for (const row of index(doc).features) {
    if (typeof row.feature === 'string') ids.add(row.feature);
  }
  return ids;
}

/**
 * Features of a graveyard with their photos, for the editor.
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 */
export async function listFeatures(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT ${FEATURE_COLUMNS} FROM features WHERE graveyard_id = $1 ORDER BY name, id`,
    [graveyardId],
  );
  const photos = await client.query(
    `SELECT p.id, p.feature_id, p.asset_id, p.caption, p.sort, a.width, a.height, a.mime
       FROM feature_photos p JOIN assets a ON a.id = p.asset_id
      WHERE p.feature_id = ANY($1::uuid[])
      ORDER BY p.sort, p.created_at`,
    [rows.map((r) => r.id)],
  );
  const byFeature = new Map();
  for (const photo of photos.rows) {
    const list = byFeature.get(photo.feature_id) ?? [];
    list.push(publicPhoto(photo));
    byFeature.set(photo.feature_id, list);
  }
  return rows.map((row) => ({ ...row, photos: byFeature.get(row.id) ?? [] }));
}

/** @param {any} row */
function publicPhoto(row) {
  return {
    id: row.id,
    asset_id: row.asset_id,
    caption: row.caption,
    sort: row.sort,
    width: row.width,
    height: row.height,
    mime: row.mime,
  };
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} featureId
 * @param {string} graveyardId
 */
async function findFeature(client, featureId, graveyardId) {
  const { rows } = await client.query(
    `SELECT ${FEATURE_COLUMNS} FROM features WHERE id = $1 AND graveyard_id = $2`,
    [featureId, graveyardId],
  );
  if (!rows[0]) throw new HttpError(404, 'Feature not found');
  return rows[0];
}

/**
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, input: any }} args
 */
export async function createFeature(client, { tenantId, graveyardId, userSub, input }) {
  const { rows } = await client.query(
    `INSERT INTO features
       (tenant_id, graveyard_id, kind, name, description, url, temporary, valid_from, valid_to,
        created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     RETURNING ${FEATURE_COLUMNS}`,
    [
      tenantId,
      graveyardId,
      input.kind,
      input.name,
      input.description,
      input.url,
      input.temporary,
      input.valid_from,
      input.valid_to,
      userSub,
    ],
  );
  return { ...rows[0], photos: [] };
}

/**
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, featureId: string, userSub: string, patch: Record<string, any> }} args
 */
export async function updateFeature(client, { graveyardId, featureId, userSub, patch }) {
  const current = await findFeature(client, featureId, graveyardId);
  const next = { ...current, ...patch };
  if (next.valid_from && next.valid_to && next.valid_from > next.valid_to) {
    throw new HttpError(400, 'valid_from must not be after valid_to');
  }
  await client.query(
    `UPDATE features
        SET name = $2, description = $3, url = $4, temporary = $5,
            valid_from = $6, valid_to = $7, updated_by = $8, updated_at = now()
      WHERE id = $1`,
    [
      featureId,
      next.name,
      next.description,
      next.url,
      next.temporary,
      next.valid_from,
      next.valid_to,
      userSub,
    ],
  );
  return { ...(await findFeature(client, featureId, graveyardId)), photos: [] };
}

/** @param {import('pg').PoolClient} client @param {string} featureId @param {string} graveyardId */
export async function deleteFeature(client, featureId, graveyardId) {
  await findFeature(client, featureId, graveyardId);
  await client.query('DELETE FROM features WHERE id = $1', [featureId]);
}

/**
 * Adds a photo. The asset must be a photo in the same graveyard.
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, featureId: string, assetId: string, caption: string }} args
 */
export async function addPhoto(client, { tenantId, graveyardId, featureId, assetId, caption }) {
  await findFeature(client, featureId, graveyardId);
  const asset = await client.query(
    `SELECT id FROM assets WHERE id = $1 AND graveyard_id = $2 AND kind = 'photo'`,
    [assetId, graveyardId],
  );
  if (!asset.rows[0]) throw new HttpError(400, 'asset_id must be a photo of this graveyard');
  const { rows } = await client.query(
    `INSERT INTO feature_photos (tenant_id, feature_id, asset_id, caption, sort)
     VALUES ($1, $2, $3, $4,
       COALESCE((SELECT MAX(sort) + 1 FROM feature_photos WHERE feature_id = $2), 0))
     RETURNING id, feature_id, asset_id, caption, sort`,
    [tenantId, featureId, assetId, caption],
  );
  return rows[0];
}

/**
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, featureId: string, photoId: string, patch: Record<string, any> }} args
 */
export async function updatePhoto(client, { graveyardId, featureId, photoId, patch }) {
  await findFeature(client, featureId, graveyardId);
  const { rows } = await client.query(
    `UPDATE feature_photos
        SET caption = COALESCE($3, caption), sort = COALESCE($4, sort)
      WHERE id = $1 AND feature_id = $2
      RETURNING id, feature_id, asset_id, caption, sort`,
    [photoId, featureId, patch.caption ?? null, patch.sort ?? null],
  );
  if (!rows[0]) throw new HttpError(404, 'Photo not found');
  return rows[0];
}

/** @param {import('pg').PoolClient} client @param {{ graveyardId: string, featureId: string, photoId: string }} args */
export async function deletePhoto(client, { graveyardId, featureId, photoId }) {
  await findFeature(client, featureId, graveyardId);
  const { rowCount } = await client.query(
    'DELETE FROM feature_photos WHERE id = $1 AND feature_id = $2',
    [photoId, featureId],
  );
  if (rowCount === 0) throw new HttpError(404, 'Photo not found');
}

/**
 * The feature as the public sees it: only when the latest published version
 * draws it, and only while it is visible today. Returns null otherwise.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} featureId
 * @param {string} [today]
 */
export async function publicFeature(client, graveyardId, featureId, today = finnishToday()) {
  const version = await client.query(
    'SELECT svg FROM map_versions WHERE graveyard_id = $1 ORDER BY version_no DESC LIMIT 1',
    [graveyardId],
  );
  if (!version.rows[0] || !featureIdsInSvg(version.rows[0].svg).has(featureId)) return null;
  const { rows } = await client.query(
    `SELECT ${FEATURE_COLUMNS} FROM features WHERE id = $1 AND graveyard_id = $2`,
    [featureId, graveyardId],
  );
  const feature = rows[0];
  if (!feature || !isVisibleOn(feature, today)) return null;
  const photos = await client.query(
    `SELECT p.caption, a.id, a.width, a.height, a.mime
       FROM feature_photos p JOIN assets a ON a.id = p.asset_id
      WHERE p.feature_id = $1 ORDER BY p.sort, p.created_at`,
    [featureId],
  );
  return {
    kind: feature.kind,
    name: feature.name,
    description: feature.description,
    url: feature.url,
    photos: photos.rows.map((p) => ({
      asset: { id: p.id, width: p.width, height: p.height, mime: p.mime, url: `../assets/${p.id}` },
      caption: p.caption,
    })),
  };
}

/**
 * Asset ids of photos belonging to features that the public may see: drawn in
 * the latest published SVG and visible today. The public asset route accepts
 * these in addition to the background.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} svgText the latest published SVG
 * @param {string} [today]
 * @returns {Promise<Set<string>>}
 */
export async function publicPhotoAssetIds(client, graveyardId, svgText, today = finnishToday()) {
  const drawn = [...featureIdsInSvg(svgText)];
  if (drawn.length === 0) return new Set();
  const { rows } = await client.query(
    `SELECT p.asset_id, f.temporary, f.valid_from::text AS valid_from, f.valid_to::text AS valid_to
       FROM feature_photos p JOIN features f ON f.id = p.feature_id
      WHERE f.graveyard_id = $1 AND f.id = ANY($2::uuid[])`,
    [graveyardId, drawn],
  );
  return new Set(rows.filter((r) => isVisibleOn(r, today)).map((r) => r.asset_id));
}
