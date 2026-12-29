/**
 * What the server works out for a mapping run started over MCP, where the editor in the
 * browser is not there to do it: the background, the section's rectangle in background
 * pixels and the known rows, all from the saved working copy; and the image of one crop
 * small enough for a tool result and for the model to read.
 */
import sharp from 'sharp';
import { loadDocument } from '../maps/service.js';
import { walkElements } from '../../shared/svg/xml.js';
import { getPoints, listBackgroundItems } from '../../web/admin/core/editOps.js';
import { knownRowsIn, SECTION_PATTERN } from '../../web/admin/core/aiKnownRows.js';
import { bgRectOf } from '../../web/shared/aiRect.js';
import { outlineMeets } from './agent.js';
import { CLIP_MARGIN_PX, createTileCache, loadSource, renderCrop } from './crops.js';
import { INK_CELL_PX, inkCellsOf } from './rowPlan.js';

/**
 * Side of an image of a run over MCP. Small enough that no known model shrinks it (some
 * shrink over 768 px), that the file fits a tool result, and that one image holds only
 * a handful of rows.
 */
export const MCP_CROP_PX = 640;
/** Over two graves of the widest kind and over the height of a row. */
export const MCP_CROP_OVERLAP_PX = 220;
/** The largest image a run may have and still be read here: no Claude model shrinks it. */
export const MCP_MAX_IMAGE_PX = 1092;
/** Most images one run started over MCP may have. */
export const MCP_MAX_CROPS = 150;
/** Most bytes of an image file in a tool result (120 000 characters as base64). */
export const MCP_MAX_IMAGE_BYTES = 90_000;
const WEBP_QUALITIES = [80, 60, 40, 25];

/**
 * The crop size and overlap of a run over MCP: never over MCP_CROP_PX, and smaller when
 * the server's own crop size is.
 *
 * @param {{ cropPx: number, cropOverlapPx: number }} ai
 */
export function mcpCropSize({ cropPx, cropOverlapPx }) {
  const size = Math.min(MCP_CROP_PX, cropPx);
  return {
    cropPx: size,
    cropOverlapPx: Math.min(cropOverlapPx, MCP_CROP_OVERLAP_PX, size - 1),
  };
}

/** Whether an image shows anything of a section, its margin included. */
export function cropMeetsSection({ x, y, width, height }, polygons) {
  const around = {
    x: x - CLIP_MARGIN_PX,
    y: y - CLIP_MARGIN_PX,
    width: width + 2 * CLIP_MARGIN_PX,
    height: height + 2 * CLIP_MARGIN_PX,
  };
  return polygons.some((outline) => outlineMeets(outline, around));
}

/** The section polygons of a map that have a plain label: label -> its outlines. */
function sectionPoints(doc) {
  /** @type {Map<string, { x: number, y: number }[][]>} */
  const out = new Map();
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-kind') !== 'section') continue;
    const label = node.getAttribute('data-section');
    if (!label || !SECTION_PATTERN.test(label)) continue;
    const points = getPoints(node);
    if (points.length < 3) continue;
    out.set(label, [...(out.get(label) ?? []), points]);
  }
  return out;
}

/**
 * The sections a run can be started on, and whether the map has a background.
 *
 * @param {import('pg').PoolClient} client transaction with tenant context set
 * @param {string} graveyardId
 */
export async function mappingAreas(client, graveyardId) {
  const doc = await loadDocument(client, graveyardId, 'working');
  return {
    sections: [...sectionPoints(doc).keys()].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    ),
    background: listBackgroundItems(doc).length > 0,
  };
}

/**
 * The area of one section on the first background, as the editor computes it.
 *
 * @param {import('pg').PoolClient} client transaction with tenant context set
 * @param {{ graveyardId: string, section: string }} input
 * @returns {Promise<{ problem: 'no_background' | 'no_section' } | {
 *   source: { kind: 'tileset' | 'asset', id: string }, clip: number[][][],
 *   rect: { x: number, y: number, width: number, height: number },
 *   knownRows: ReturnType<typeof knownRowsIn> }>}
 */
export async function sectionArea(client, { graveyardId, section }) {
  const doc = await loadDocument(client, graveyardId, 'working');
  const item = listBackgroundItems(doc)[0];
  if (!item) return { problem: 'no_background' };
  const outlines = sectionPoints(doc).get(section);
  if (!outlines) return { problem: 'no_section' };
  const source = item.tileset
    ? { kind: 'tileset', id: item.tileset }
    : { kind: 'asset', id: item.asset };
  const { width, height } = await loadSource(client, { graveyardId, source });
  const points = outlines.flat();
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const geo = { dx: item.dx ?? 0, dy: item.dy ?? 0, scale: item.scale || 1 };
  const rect = bgRectOf(
    { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    geo,
    { w: width, h: height },
  );
  const clip = outlines.map((outline) =>
    outline.map((p) => [
      Math.round((p.x - geo.dx) / geo.scale),
      Math.round((p.y - geo.dy) / geo.scale),
    ]),
  );
  return { source, rect, clip, knownRows: knownRowsIn(doc, { rect, geo }) };
}

/**
 * The image of a rendered crop, at its own size: the PNG when it is small enough, else
 * WebP at falling quality. Never a shrunk image, which would shift every corner. Null
 * when nothing fits.
 *
 * @param {{ png: Buffer, gray: Buffer, width: number, height: number }} rendered
 * @param {number} [maxBytes]
 * @returns {Promise<{ data: Buffer, mimeType: 'image/png' | 'image/webp' } | null>}
 */
export async function encodeCropImage(
  { png, gray, width, height },
  maxBytes = MCP_MAX_IMAGE_BYTES,
) {
  if (png.length <= maxBytes) return { data: png, mimeType: 'image/png' };
  for (const quality of WEBP_QUALITIES) {
    const data = await sharp(gray, { raw: { width, height, channels: 1 } })
      .webp({ quality })
      .toBuffer();
    if (data.length <= maxBytes) return { data, mimeType: 'image/webp' };
  }
  return null;
}

/**
 * One planned image (a crop from rowPlan.js, possibly scaled), rendered and encoded
 * within MCP_MAX_IMAGE_BYTES. Null when the image is still too large, so the caller can
 * split its rows into smaller images. A single row is scaled down by the planner, never
 * cut here.
 *
 * @param {{ source: object, crop: { x:number, y:number, width:number, height:number, scale?:number }, clip?: object[], storage: object, tiles?: object }} input
 * @returns {Promise<{ crop: object, image: { data: Buffer, mimeType: string }, blank: boolean } | null>}
 */
export async function renderPlannedImage({ source, crop, clip, storage, tiles }) {
  const rendered = await renderCrop({ source, crop, clip, storage, tiles });
  const image = await encodeCropImage(rendered);
  if (!image) return null;
  return { crop, image, blank: rendered.blank };
}

/** Tile edge for counting ink. A multiple of INK_CELL_PX, so no cell spans two tiles. */
const INK_TILE_PX = 640;

/**
 * Ink cells of a section, counted tile by tile from the stored background. Renders outside
 * any transaction; the result is stored with the run, so the check stage never renders.
 *
 * @param {{ source: object, rect: { x:number, y:number, width:number, height:number }, clip?: object[], storage: object }} input
 * @returns {Promise<Array<{x:number, y:number, n:number}>>}
 */
export async function inkCellsOfSection({ source, rect, clip, storage }) {
  const tiles = createTileCache();
  const x0 = Math.floor(rect.x / INK_CELL_PX) * INK_CELL_PX;
  const y0 = Math.floor(rect.y / INK_CELL_PX) * INK_CELL_PX;
  const x1 = Math.min(source.width, rect.x + rect.width);
  const y1 = Math.min(source.height, rect.y + rect.height);
  const cells = [];
  for (let y = y0; y < y1; y += INK_TILE_PX) {
    for (let x = x0; x < x1; x += INK_TILE_PX) {
      const width = Math.min(INK_TILE_PX, source.width - x);
      const height = Math.min(INK_TILE_PX, source.height - y);
      if (width <= 0 || height <= 0) continue;
      const rendered = await renderCrop({
        source,
        crop: { x, y, width, height },
        clip,
        storage,
        tiles,
      });
      cells.push(...inkCellsOf(rendered.gray, rendered.width, rendered.height, x, y));
    }
  }
  return cells;
}
