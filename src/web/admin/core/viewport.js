/**
 * Screen ↔ vector transform for the editor canvas. Pure functions, no DOM.
 *
 * A viewport maps vector units to screen pixels: screen = vector * zoom + pan.
 * Zoom runs from 10% to 4000% (0.1 to 40).
 */

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 40;

/**
 * @typedef {{ width: number, height: number, zoom: number, panX: number, panY: number }} Viewport
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ minX: number, minY: number, maxX: number, maxY: number }} Box
 */

/**
 * @param {{ width: number, height: number, zoom?: number, panX?: number, panY?: number }} init
 * @returns {Viewport}
 */
export function createViewport({ width, height, zoom = 1, panX = 0, panY = 0 }) {
  return { width, height, zoom: clampZoom(zoom), panX, panY };
}

/** @param {number} zoom @returns {number} the zoom limited to the editor range */
export function clampZoom(zoom) {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * @param {Viewport} vp
 * @param {number} sx screen x in pixels, relative to the canvas
 * @param {number} sy
 * @returns {Point} vector coordinates
 */
export function toVector(vp, sx, sy) {
  return { x: (sx - vp.panX) / vp.zoom, y: (sy - vp.panY) / vp.zoom };
}

/**
 * @param {Viewport} vp
 * @param {number} x vector x
 * @param {number} y vector y
 * @returns {Point} screen pixels
 */
export function toScreen(vp, x, y) {
  return { x: x * vp.zoom + vp.panX, y: y * vp.zoom + vp.panY };
}

/**
 * Zooms by `factor` around a screen point, keeping the point under the cursor
 * where it was.
 *
 * @param {Viewport} vp
 * @param {number} sx
 * @param {number} sy
 * @param {number} factor multiplier, for example 1.1 to zoom in
 * @returns {Viewport}
 */
export function zoomAt(vp, sx, sy, factor) {
  const zoom = clampZoom(vp.zoom * factor);
  const anchor = toVector(vp, sx, sy);
  return {
    ...vp,
    zoom,
    panX: sx - anchor.x * zoom,
    panY: sy - anchor.y * zoom,
  };
}

/** @param {Viewport} vp @param {number} dx screen pixels @param {number} dy */
export function panBy(vp, dx, dy) {
  return { ...vp, panX: vp.panX + dx, panY: vp.panY + dy };
}

/**
 * Centres a vector box in the viewport at the largest zoom that fits it.
 *
 * @param {Viewport} vp
 * @param {Box} box
 * @param {number} [paddingPx=24]
 * @returns {Viewport}
 */
export function fitBox(vp, box, paddingPx = 24) {
  const w = Math.max(1, box.maxX - box.minX);
  const h = Math.max(1, box.maxY - box.minY);
  const availW = Math.max(1, vp.width - paddingPx * 2);
  const availH = Math.max(1, vp.height - paddingPx * 2);
  const zoom = clampZoom(Math.min(availW / w, availH / h));
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  return {
    ...vp,
    zoom,
    panX: vp.width / 2 - cx * zoom,
    panY: vp.height / 2 - cy * zoom,
  };
}

/**
 * Converts a screen distance into vector units at the current zoom.
 * @param {Viewport} vp
 * @param {number} px
 * @returns {number}
 */
export function pxToVector(vp, px) {
  return px / vp.zoom;
}
