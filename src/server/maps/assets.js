import { createHash } from 'node:crypto';
import { z } from 'zod';
import { index } from '../../shared/svg/index.js';
import { HttpError } from '../middleware/errors.js';
import { detectImage } from '../storage/images.js';
import { readZip, ZipError } from '../storage/zip.js';
import { inspectStored } from './documents.js';

export const ASSET_KINDS = ['background', 'photo', 'tile'];
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
export const MAX_SIGMA_BYTES = 100 * 1024 * 1024;
const MAX_TILESET_TILES = 500;
const MAX_MANIFEST_BYTES = 1024 * 1024;

const tileSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  file: z
    .string()
    .min(1)
    .max(300)
    .refine((f) => !f.startsWith('/') && !f.includes('\\') && !f.split('/').includes('..'), {
      message: 'Tile file path must be a safe relative path',
    }),
});

const manifestSchema = z.object({
  format: z.literal('sigma-tileset').optional(),
  version: z.literal(1),
  name: z.string().trim().min(1).max(200).optional(),
  width: z.number().int().min(1).max(200000),
  height: z.number().int().min(1).max(200000),
  tileWidth: z.number().int().min(1).optional(),
  tileHeight: z.number().int().min(1).optional(),
  tiles: z.array(tileSchema).min(1).max(MAX_TILESET_TILES),
});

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
  if (!ASSET_KINDS.includes(kind)) {
    throw new HttpError(400, 'kind must be background, photo or tile');
  }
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
 * A tileset of this graveyard stored from the same file, if every one of its tile
 * files is still in storage. Only rows of the caller's tenant are considered.
 */
async function findReusableTileset(client, storage, { tenantId, graveyardId, sourceSha256 }) {
  const { rows } = await client.query(
    `SELECT id, name, width, height, manifest, created_at FROM background_tilesets
      WHERE tenant_id = $1 AND graveyard_id = $2 AND source_sha256 = $3
      ORDER BY created_at DESC LIMIT 1`,
    [tenantId, graveyardId, sourceSha256],
  );
  const candidate = rows[0];
  if (!candidate) return null;
  const tiles = candidate.manifest?.tiles ?? [];
  if (tiles.length === 0) return null;
  const assetIds = [...new Set(tiles.map((tile) => tile.asset))];
  const { rows: assets } = await client.query(
    'SELECT id, storage_key FROM assets WHERE tenant_id = $1 AND id = ANY($2::uuid[])',
    [tenantId, assetIds],
  );
  if (assets.length !== assetIds.length) return null;
  for (const asset of assets) {
    if (!(await storage.head(asset.storage_key))) return null;
  }
  return candidate;
}

/**
 * Unpacks a `.sigma` archive (ZIP containing `manifest.json` and tile images),
 * stores every tile as a `tile` asset, and records the tileset row.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, userSub: string, buffer: Buffer,
 *   storage: { put: (key: string, body: Buffer, mime: string) => Promise<void> },
 *   defaultName?: string }} input
 */
export async function storeTileset(
  client,
  { tenantId, graveyardId, userSub, buffer, storage, defaultName = 'Tileset' },
) {
  if (buffer.byteLength === 0) throw new HttpError(400, 'The file is empty');
  if (buffer.byteLength > MAX_SIGMA_BYTES) throw new HttpError(413, 'Tileset archive is too large');

  // The same file uploaded again reuses the stored tileset, as long as every
  // tile file is still in storage. A tileset without a hash is never matched.
  const sourceSha256 = createHash('sha256').update(buffer).digest('hex');
  const existing = await findReusableTileset(client, storage, {
    tenantId,
    graveyardId,
    sourceSha256,
  });
  if (existing) return { tileset: existing, reused: true };

  let entries;
  try {
    entries = readZip(buffer, {
      maxEntries: MAX_TILESET_TILES + 10,
      maxEntryBytes: MAX_ASSET_BYTES,
      maxTotalBytes: MAX_SIGMA_BYTES * 2,
    });
  } catch (err) {
    if (err instanceof ZipError) throw new HttpError(400, err.message);
    throw err;
  }

  const manifestBuf = entries.get('manifest.json') ?? entries.get('./manifest.json');
  if (!manifestBuf) {
    throw new HttpError(400, 'The .sigma archive must contain manifest.json at the root');
  }
  if (manifestBuf.byteLength > MAX_MANIFEST_BYTES) {
    throw new HttpError(400, 'manifest.json is too large');
  }

  let parsedJson;
  try {
    parsedJson = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'manifest.json is not valid JSON');
  }

  const checked = manifestSchema.safeParse(parsedJson);
  if (!checked.success) {
    const first = checked.error.issues[0];
    throw new HttpError(
      400,
      `Invalid manifest.json: ${first?.path?.join('.') || 'root'} ${first?.message ?? ''}`.trim(),
    );
  }

  const m = checked.data;
  const name = (m.name || defaultName || 'Tileset').slice(0, 200);
  const storedTiles = [];
  for (const tile of m.tiles) {
    const cleanPath = tile.file.replace(/^\.\//, '');
    const tileBuf = entries.get(cleanPath) ?? entries.get(`./${cleanPath}`);
    if (!tileBuf) {
      throw new HttpError(400, `Missing tile file in archive: ${tile.file}`);
    }
    const { row } = await storeAsset(client, {
      tenantId,
      graveyardId,
      userSub,
      kind: 'tile',
      buffer: tileBuf,
      storage,
    });
    storedTiles.push({
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
      asset: row.id,
    });
  }

  const manifest = {
    format: 'sigma-tileset',
    version: 1,
    name,
    width: m.width,
    height: m.height,
    ...(m.tileWidth ? { tileWidth: m.tileWidth } : {}),
    ...(m.tileHeight ? { tileHeight: m.tileHeight } : {}),
    tiles: storedTiles,
  };

  const { rows } = await client.query(
    `INSERT INTO background_tilesets
       (tenant_id, graveyard_id, name, width, height, manifest, created_by, source_sha256)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING id, name, width, height, manifest, created_at`,
    [
      tenantId,
      graveyardId,
      name,
      m.width,
      m.height,
      JSON.stringify(manifest),
      userSub,
      sourceSha256,
    ],
  );
  return { tileset: rows[0], reused: false };
}

/**
 * Asset ids that the given SVG refers to directly in its background layer.
 *
 * @param {string} svgText
 * @returns {Set<string>}
 */
export function referencedAssetIds(svgText) {
  const { doc } = inspectStored(svgText);
  const ids = new Set();
  for (const layer of index(doc).layers) {
    if (layer.layer !== 'background') continue;
    if (typeof layer.asset === 'string') ids.add(layer.asset);
    for (const bg of layer.backgrounds ?? []) {
      if (typeof bg.asset === 'string') ids.add(bg.asset);
    }
  }
  return ids;
}

/**
 * Tileset ids that the given SVG refers to in its background layer.
 *
 * @param {string} svgText
 * @returns {Set<string>}
 */
export function referencedTilesetIds(svgText) {
  const { doc } = inspectStored(svgText);
  const ids = new Set();
  for (const layer of index(doc).layers) {
    if (layer.layer !== 'background') continue;
    if (typeof layer.tileset === 'string') ids.add(layer.tileset);
    for (const bg of layer.backgrounds ?? []) {
      if (typeof bg.tileset === 'string') ids.add(bg.tileset);
    }
  }
  return ids;
}
