/**
 * What the server works out for a mapping run started over MCP, where the editor in the
 * browser is not there to do it: the background, the section's rectangle in background
 * pixels and the known rows, all from the saved working copy; and the image of one crop
 * small enough for a tool result.
 */
import sharp from 'sharp';
import { loadDocument } from '../maps/service.js';
import { walkElements } from '../../shared/svg/xml.js';
import { getPoints, listBackgroundItems } from '../../web/admin/core/editOps.js';
import { knownRowsIn, SECTION_PATTERN } from '../../web/admin/core/aiKnownRows.js';
import { bgRectOf } from '../../web/shared/aiRect.js';
import { loadSource } from './crops.js';

/** The largest square image no Claude model shrinks: 39 x 39 patches of 28 px, limit 1568. */
export const MCP_CROP_PX = 1092;
export const MCP_CROP_OVERLAP_PX = 350;
/** Most images one run started over MCP may have. */
export const MCP_MAX_CROPS = 60;
/** Most bytes of an image file in a tool result (120 000 characters as base64). */
export const MCP_MAX_IMAGE_BYTES = 90_000;
const WEBP_QUALITIES = [80, 60, 40, 25];

/**
 * The crop size and overlap of a run over MCP: never over 1092 px, and smaller when the
 * server's own crop size is.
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

/** The section polygons of a map that have a plain label: label -> all their points. */
function sectionPoints(doc) {
  /** @type {Map<string, { x: number, y: number }[]>} */
  const out = new Map();
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-kind') !== 'section') continue;
    const label = node.getAttribute('data-section');
    if (!label || !SECTION_PATTERN.test(label)) continue;
    const points = getPoints(node);
    if (points.length < 3) continue;
    out.set(label, [...(out.get(label) ?? []), ...points]);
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
 *   source: { kind: 'tileset' | 'asset', id: string },
 *   rect: { x: number, y: number, width: number, height: number },
 *   knownRows: ReturnType<typeof knownRowsIn> }>}
 */
export async function sectionArea(client, { graveyardId, section }) {
  const doc = await loadDocument(client, graveyardId, 'working');
  const item = listBackgroundItems(doc)[0];
  if (!item) return { problem: 'no_background' };
  const points = sectionPoints(doc).get(section);
  if (!points) return { problem: 'no_section' };
  const source = item.tileset
    ? { kind: 'tileset', id: item.tileset }
    : { kind: 'asset', id: item.asset };
  const { width, height } = await loadSource(client, { graveyardId, source });
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const geo = { dx: item.dx ?? 0, dy: item.dy ?? 0, scale: item.scale || 1 };
  const rect = bgRectOf(
    { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    geo,
    { w: width, h: height },
  );
  return { source, rect, knownRows: knownRowsIn(doc, { rect, geo }) };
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
