/**
 * Light PNG preview renderer: rasterises a map SVG with sharp (librsvg) and
 * composites its tiled background picture. No browser is started, so it works
 * in the production image, where Playwright is not installed.
 *
 * Memory: one background tile is read, resized and composited at a time, and
 * sharp runs with one thread and no cache, so a large tileset stays bounded by
 * the output size, not by the source size.
 */

import sharp from 'sharp';
import { parse, serialize } from '../../shared/svg/index.js';
import { childElements, attr } from '../../shared/svg/xml.js';

sharp.cache(false);
sharp.concurrency(1);

/** Background pictures are drawn faint, as in the earlier preview. */
export const PREVIEW_BACKGROUND_OPACITY = 0.3;

const COMPOSITE_BATCH = 8;

/**
 * @typedef {{ x: number, y: number, width: number, height: number, asset: string }} TileRef
 * @typedef {{ dx: number, dy: number, scale: number, tiles: TileRef[] }} BackgroundPlacement
 *
 * @param {string} svgContent
 * @returns {{ viewBox: [number, number, number, number], placements: BackgroundPlacement[], vectorSvg: string }}
 */
export function planPreview(svgContent) {
  const doc = parse(svgContent);
  const root = doc.documentElement;
  const vb = (attr(root, 'viewBox') ?? '0 0 1000 1000')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n)) || vb[2] <= 0 || vb[3] <= 0) {
    throw new Error('The map has no usable viewBox');
  }
  const placements = [];
  for (const layer of childElements(root)) {
    if (attr(layer, 'data-layer') !== 'background') continue;
    for (const item of childElements(layer)) {
      const tilesetId = attr(item, 'data-tileset');
      const assetId = attr(item, 'data-asset');
      if (!tilesetId && !assetId) continue;
      // The caller turns each placement into tiles: a tileset's manifest tiles,
      // or one image asset covering the whole picture.
      placements.push({
        tileset: tilesetId,
        asset: assetId,
        dx: Number(attr(item, 'data-dx') ?? 0),
        dy: Number(attr(item, 'data-dy') ?? 0),
        scale: Number(attr(item, 'data-scale') ?? 1),
      });
    }
    layer.parentNode.removeChild(layer);
  }
  return { viewBox: vb, placements, vectorSvg: serialize(doc) };
}

/**
 * @param {{
 *   svgContent: string,
 *   backgrounds: Array<{ dx: number, dy: number, scale: number, tiles: TileRef[] }>,
 *   readTile: (assetId: string) => Promise<Buffer | null>,
 *   width?: number,
 *   height?: number,
 * }} options
 * @returns {Promise<{ pngBuffer: Buffer, widthPx: number, heightPx: number, fileSizeBytes: number, generationMs: number, missingTiles: number }>}
 */
export async function renderPreview({
  svgContent,
  backgrounds = [],
  readTile,
  width = 1600,
  height = 1200,
}) {
  const started = Date.now();
  const { viewBox, vectorSvg } = planPreview(svgContent);
  const [minX, minY, vbW, vbH] = viewBox;
  const k = Math.min(width / vbW, height / vbH);
  const outW = Math.max(1, Math.round(vbW * k));
  const outH = Math.max(1, Math.round(vbH * k));
  const offX = Math.round((width - outW) / 2);
  const offY = Math.round((height - outH) / 2);

  // Vector layer: rasterised at its final size with a transparent background.
  const density = Math.max(1, (72 * outW) / vbW);
  const vector = await sharp(Buffer.from(withPreviewStyle(vectorSvg)), { density })
    .resize(outW, outH, { fit: 'fill' })
    .png()
    .toBuffer();

  // Background: a white canvas with each tile composited faintly, in batches.
  let canvas = sharp({
    create: { width, height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  }).png();
  let missingTiles = 0;
  let pending = [];
  let base = await canvas.toBuffer();

  const flush = async () => {
    if (pending.length === 0) return;
    base = await sharp(base).composite(pending).png().toBuffer();
    pending = [];
  };

  for (const bg of backgrounds) {
    for (const tile of bg.tiles) {
      const buf = await readTile(tile.asset);
      if (!buf) {
        missingTiles += 1;
        continue;
      }
      const left = offX + (bg.dx + tile.x * bg.scale - minX) * k;
      const top = offY + (bg.dy + tile.y * bg.scale - minY) * k;
      const tw = Math.max(1, Math.round(tile.width * bg.scale * k));
      const th = Math.max(1, Math.round(tile.height * bg.scale * k));
      const piece = await clipToCanvas(
        buf,
        Math.round(left),
        Math.round(top),
        tw,
        th,
        width,
        height,
      );
      if (!piece) continue;
      pending.push(piece);
      if (pending.length >= COMPOSITE_BATCH) await flush();
    }
  }
  await flush();

  const pngBuffer = await sharp(base)
    .composite([{ input: vector, left: offX, top: offY }])
    .flatten({ background: '#ffffff' })
    .grayscale()
    .png({ compressionLevel: 9 })
    .toBuffer();

  return {
    pngBuffer,
    widthPx: width,
    heightPx: height,
    fileSizeBytes: pngBuffer.length,
    generationMs: Date.now() - started,
    missingTiles,
  };
}

/**
 * Plain line drawing for the preview: outlines in black, sections in light grey,
 * grave dots filled. The editor's own styling is not part of the saved map.
 */
export function withPreviewStyle(svg) {
  const style =
    '<style>*{fill:none;stroke:#000;stroke-width:1.5;vector-effect:non-scaling-stroke}' +
    '[data-kind="section"]{fill:#e8e8e8}' +
    'circle{fill:#000;stroke:none}' +
    '[data-kind="road"],[data-kind="pathway"]{fill:#d0d0d0}</style>';
  return svg.replace(/(<svg\b[^>]*>)/, `$1${style}`);
}

/**
 * Resizes one tile and cuts away whatever lies outside the canvas. Returns the
 * composite entry, or null when the tile is entirely outside.
 */
async function clipToCanvas(buf, left, top, tw, th, canvasW, canvasH) {
  const right = left + tw;
  const bottom = top + th;
  if (right <= 0 || bottom <= 0 || left >= canvasW || top >= canvasH) return null;
  const cutLeft = Math.max(0, -left);
  const cutTop = Math.max(0, -top);
  const visW = Math.min(right, canvasW) - Math.max(left, 0);
  const visH = Math.min(bottom, canvasH) - Math.max(top, 0);
  let image = sharp(buf).resize(tw, th, { fit: 'fill' }).ensureAlpha(PREVIEW_BACKGROUND_OPACITY);
  if (cutLeft || cutTop || visW !== tw || visH !== th) {
    image = image.extract({ left: cutLeft, top: cutTop, width: visW, height: visH });
  }
  return { input: await image.png().toBuffer(), left: Math.max(left, 0), top: Math.max(top, 0) };
}
