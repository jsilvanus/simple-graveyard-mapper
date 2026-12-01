import { createHash } from 'node:crypto';
import { index } from '../../shared/svg/index.js';
import { HttpError } from '../middleware/errors.js';
import { detectImage } from '../storage/images.js';
import { inspectStored } from './documents.js';

export const ASSET_KINDS = ['background', 'photo'];
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;

/**
 * Stores an uploaded image after checking its bytes. The name and the client's
 * MIME type are ignored: only the magic bytes decide what the file is.
 *
 * @param {import('pg').PoolClient} client transaction with tenant context set
 * @param {{ tenantId: string, graveyardId: string, userSub: string, kind: string,
 *   buffer: Buffer, storage: { put: (key: string, body: Buffer, mime: string) => Promise<void> } }} input
 * @returns {Promise<{ row: any, sha256: string }>} the inserted row
 */
export async function storeAsset(
  client,
  { tenantId, graveyardId, userSub, kind, buffer, storage },
) {
  if (!ASSET_KINDS.includes(kind)) throw new HttpError(400, 'kind must be background or photo');
  if (buffer.byteLength === 0) throw new HttpError(400, 'The file is empty');
  if (buffer.byteLength > MAX_ASSET_BYTES) throw new HttpError(413, 'File is too large');

  const image = detectImage(buffer);
  if (!image) {
    throw new HttpError(415, 'Only PNG, JPEG and WebP images are accepted');
  }
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const storageKey = `${tenantId}/${graveyardId}/${sha256}`;
  await storage.put(storageKey, buffer, image.mime);

  const { rows } = await client.query(
    `INSERT INTO assets
       (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256, width, height, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, kind, mime, bytes, sha256, width, height, created_at`,
    [
      tenantId,
      graveyardId,
      kind,
      storageKey,
      image.mime,
      buffer.byteLength,
      sha256,
      image.width,
      image.height,
      userSub,
    ],
  );
  return { row: rows[0], sha256 };
}

/**
 * Asset ids that the given published SVG refers to. Today that is the
 * background layer only; feature photos join in P7.
 *
 * @param {string} svgText
 * @returns {Set<string>}
 */
export function referencedAssetIds(svgText) {
  const { doc } = inspectStored(svgText);
  const ids = new Set();
  for (const layer of index(doc).layers) {
    if (layer.layer === 'background' && typeof layer.asset === 'string') ids.add(layer.asset);
  }
  return ids;
}
