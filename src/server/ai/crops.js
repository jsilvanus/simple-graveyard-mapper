/**
 * Crops of a background image for the AI mapping tool. Pure geometry
 * (planCrops, imageTokens, isBlank) plus the two steps that touch data: loadSource
 * reads the tiles of one background from the database, and renderCrop draws one
 * crop as a greyscale PNG from the stored tile files.
 */
import sharp from 'sharp';
import { HttpError } from '../middleware/errors.js';

/** Image token cost of an image, per the model's documentation: one token per 28 x 28 pixel patch. */
const PATCH_PX = 28;
/** Largest decoded tile the renderer accepts, in pixels (a 100 MP scan is already very large). */
const LIMIT_INPUT_PIXELS = 100_000_000;
/** Tiles decoded and kept for one run, in bytes of greyscale pixels. */
const TILE_CACHE_BYTES = 64 * 1024 * 1024;
/** A crop with less than this share of dark pixels is blank. */
const BLANK_DARK_SHARE = 0.002;
const DARK_LEVEL = 128;

/**
 * Starts of the pieces along one axis. Neighbours overlap by at least `overlap`,
 * and the last piece ends exactly at the end of the span.
 *
 * @param {number} length
 * @param {number} size
 * @param {number} overlap
 * @returns {number[]} offsets from the start of the span
 */
function axisStarts(length, size, overlap) {
  if (length <= size) return [0];
  const step = size - overlap;
  const count = Math.ceil((length - size) / step) + 1;
  const starts = [];
  for (let i = 0; i < count; i += 1) starts.push(Math.min(i * step, length - size));
  return starts;
}

/**
 * Splits a rectangle into crops no larger than `cropPx` a side. Neighbouring
 * crops overlap by at least `overlapPx`, so a row cut by one crop edge is whole
 * in the next. A rectangle no larger than `cropPx` is one crop.
 *
 * @param {{ x: number, y: number, width: number, height: number }} rect whole pixels
 * @param {{ cropPx: number, overlapPx: number }} options
 * @returns {{ x: number, y: number, width: number, height: number }[]} row by row, top left first
 */
export function planCrops(rect, { cropPx, overlapPx }) {
  for (const value of [rect.x, rect.y, rect.width, rect.height, cropPx, overlapPx]) {
    if (!Number.isInteger(value)) throw new TypeError('crop geometry must be whole numbers');
  }
  if (rect.width < 1 || rect.height < 1) throw new TypeError('the rectangle must not be empty');
  if (cropPx < 1 || overlapPx < 0 || overlapPx >= cropPx) {
    throw new TypeError('overlap must be smaller than the crop size');
  }
  const xs = axisStarts(rect.width, cropPx, overlapPx);
  const ys = axisStarts(rect.height, cropPx, overlapPx);
  const crops = [];
  for (const dy of ys) {
    for (const dx of xs) {
      crops.push({
        x: rect.x + dx,
        y: rect.y + dy,
        width: Math.min(cropPx, rect.width),
        height: Math.min(cropPx, rect.height),
      });
    }
  }
  return crops;
}

/**
 * Input tokens of one image of the given size.
 *
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function imageTokens(width, height) {
  return Math.ceil(width / PATCH_PX) * Math.ceil(height / PATCH_PX);
}

/**
 * A crop is blank when almost none of its pixels are dark. Blank crops are not sent.
 *
 * @param {Buffer} gray one byte per pixel, greyscale
 * @returns {boolean}
 */
export function isBlank(gray) {
  if (gray.length === 0) return true;
  let dark = 0;
  for (let i = 0; i < gray.length; i += 1) if (gray[i] < DARK_LEVEL) dark += 1;
  return dark / gray.length < BLANK_DARK_SHARE;
}

/**
 * A small least-recently-used cache of decoded tiles, bounded in bytes.
 *
 * @param {{ maxBytes?: number }} [options]
 */
export function createTileCache({ maxBytes = TILE_CACHE_BYTES } = {}) {
  /** @type {Map<string, { data: Buffer, width: number, height: number }>} */
  const entries = new Map();
  let bytes = 0;
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    },
    set(key, value) {
      if (entries.has(key)) return;
      entries.set(key, value);
      bytes += value.data.length;
      while (bytes > maxBytes && entries.size > 1) {
        const oldest = entries.keys().next().value;
        bytes -= entries.get(oldest).data.length;
        entries.delete(oldest);
      }
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Reads the tiles of a background the graveyard owns. Tiles are returned in the
 * image's own pixels, with the storage key of their file. A tile whose asset is
 * gone keeps a null key; renderCrop refuses a crop that such a tile meets.
 *
 * @param {import('pg').PoolClient} client transaction with tenant context set
 * @param {{ graveyardId: string, source: { kind: 'tileset' | 'asset', id: string } }} input
 * @returns {Promise<{ width: number, height: number, tiles: { x: number, y: number,
 *   width: number, height: number, storageKey: string | null }[] }>}
 */
export async function loadSource(client, { graveyardId, source }) {
  if (source.kind === 'asset') {
    const { rows } = await client.query(
      `SELECT storage_key, width, height FROM assets
        WHERE id = $1 AND graveyard_id = $2 AND kind = 'background'`,
      [source.id, graveyardId],
    );
    const row = rows[0];
    if (!row) throw new HttpError(404, 'Background not found');
    return {
      width: row.width,
      height: row.height,
      tiles: [{ x: 0, y: 0, width: row.width, height: row.height, storageKey: row.storage_key }],
    };
  }

  const { rows } = await client.query(
    `SELECT width, height, manifest FROM background_tilesets WHERE id = $1 AND graveyard_id = $2`,
    [source.id, graveyardId],
  );
  const tileset = rows[0];
  if (!tileset) throw new HttpError(404, 'Tileset not found');
  const placed = Array.isArray(tileset.manifest?.tiles) ? tileset.manifest.tiles : [];
  const assetIds = placed.map((tile) => tile.asset).filter((id) => typeof id === 'string');
  const { rows: assets } = await client.query(
    `SELECT id, storage_key FROM assets
      WHERE id = ANY($1::uuid[]) AND graveyard_id = $2 AND kind = 'tile'`,
    [assetIds, graveyardId],
  );
  const keys = new Map(assets.map((asset) => [asset.id, asset.storage_key]));
  return {
    width: tileset.width,
    height: tileset.height,
    tiles: placed.map((tile) => ({
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
      storageKey: keys.get(tile.asset) ?? null,
    })),
  };
}

/** How far outside a section the picture is still shown, so a row on its border is whole. */
export const CLIP_MARGIN_PX = 60;

/** Whitens the pixels of a crop that are away from every polygon. */
async function whiteOutside(gray, { x, y, width, height }, polygons) {
  const shapes = polygons
    .map(
      (points) =>
        `<polygon points="${points.map(([px, py]) => `${px - x},${py - y}`).join(' ')}"/>`,
    )
    .join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<g stroke="black" stroke-width="${2 * CLIP_MARGIN_PX}" stroke-linejoin="round">${shapes}</g></svg>`;
  const mask = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  for (let i = 0; i < gray.length; i += 1) if (mask[i] < 128) gray[i] = 255;
}

/** The code of the error a crop raises when a map image it needs is not in storage. */
export const BACKGROUND_MISSING = 'background_missing';

/**
 * A crop meets a tile whose image file is missing, so the crop cannot be read as it is.
 * Carries no storage key and no path: the message is safe to show and to log.
 */
export class BackgroundMissingError extends Error {
  constructor() {
    super('The map image file is missing from storage');
    this.name = 'BackgroundMissingError';
    this.code = BACKGROUND_MISSING;
  }
}

/**
 * Decodes one tile to greyscale at the size the manifest gives it.
 *
 * @param {Buffer} body
 * @param {{ width: number, height: number }} size
 */
async function decodeTile(body, size) {
  const { data, info } = await sharp(body, { limitInputPixels: LIMIT_INPUT_PIXELS })
    .resize(size.width, size.height, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Draws one crop as a greyscale PNG. With `clip` (polygons in image pixels), everything
 * further than CLIP_MARGIN_PX from all of them is white. Only tiles that meet the crop are read;
 * where no tile is in the manifest, the crop is white. A tile that meets the crop
 * but has no stored file (no key, or the file is not in storage) throws a
 * BackgroundMissingError: a crop drawn with a hole in it would count as blank.
 * The PNG has no metadata.
 *
 * @param {{
 *   source: Awaited<ReturnType<typeof loadSource>>,
 *   crop: { x: number, y: number, width: number, height: number },
 *   storage: { get: (key: string) => Promise<{ body: Buffer } | null> },
 *   tiles?: ReturnType<typeof createTileCache>,
 * }} input
 * @returns {Promise<{ png: Buffer, gray: Buffer, width: number, height: number, blank: boolean }>}
 * @throws {BackgroundMissingError} when a tile the crop meets has no stored file
 */
export async function renderCrop({ source, crop, clip, storage, tiles = createTileCache() }) {
  const { width, height } = crop;
  const gray = Buffer.alloc(width * height, 255);

  for (const tile of source.tiles) {
    const left = Math.max(crop.x, tile.x);
    const top = Math.max(crop.y, tile.y);
    const right = Math.min(crop.x + width, tile.x + tile.width);
    const bottom = Math.min(crop.y + height, tile.y + tile.height);
    if (left >= right || top >= bottom) continue;
    if (!tile.storageKey) throw new BackgroundMissingError();

    const cacheKey = `${tile.storageKey}:${tile.width}x${tile.height}`;
    let decoded = tiles.get(cacheKey);
    if (!decoded) {
      const stored = await storage.get(tile.storageKey);
      if (!stored) throw new BackgroundMissingError();
      decoded = await decodeTile(stored.body, { width: tile.width, height: tile.height });
      tiles.set(cacheKey, decoded);
    }

    const spanWidth = right - left;
    for (let row = top; row < bottom; row += 1) {
      const from = (row - tile.y) * decoded.width + (left - tile.x);
      const to = (row - crop.y) * width + (left - crop.x);
      decoded.data.copy(gray, to, from, from + spanWidth);
    }
  }

  if (clip?.length) await whiteOutside(gray, crop, clip);

  // A scaled crop is sent smaller: width * scale by height * scale. Corners sent back are
  // divided by the same scale before they are stored.
  const scale = crop.scale ?? 1;
  let out = gray;
  let outW = width;
  let outH = height;
  if (scale !== 1) {
    outW = Math.max(1, Math.round(width * scale));
    outH = Math.max(1, Math.round(height * scale));
    out = await sharp(gray, { raw: { width, height, channels: 1 } })
      .resize(outW, outH, { kernel: 'lanczos3' })
      .toColourspace('b-w')
      .raw()
      .toBuffer();
  }

  // b-w keeps the PNG greyscale (colour type 0); a 1-channel input alone is written as RGB.
  const png = await sharp(out, { raw: { width: outW, height: outH, channels: 1 } })
    .toColourspace('b-w')
    .png()
    .toBuffer();
  return { png, gray: out, width: outW, height: outH, blank: isBlank(out), scale };
}
