/**
 * Conversions between the three spaces a row's corner lives in during the AI review:
 *
 * - crop pixels: the image the model was shown, at the crop's `scale` (a find image is half size). Stored rows
 *   are in crop pixels already; the scale is applied only where a known row is sent to the model;
 * - background pixels: the scanned map picture, where a crop starts at (crop.x, crop.y);
 * - map units: the editor's coordinates, background pixels times the item's `scale`, offset by its `dx`/`dy`.
 *
 * They mirror the server (knownRowsForCrop: crop px = (bg - crop.x) * crop.scale) and the editor
 * (aiMapping.js: map = dx + bg * scale). Keeping them here lets the zoomed review move a corner
 * through the same path as the map's handles, and a unit test can prove the round trip.
 */

/** @param {{x:number,y:number,scale?:number}} crop  @param {{x:number,y:number}} p crop px */
export function cropToBg(crop, p) {
  const s = crop.scale ?? 1;
  return { x: crop.x + p.x / s, y: crop.y + p.y / s };
}

/** @param {{x:number,y:number,scale?:number}} crop  @param {{x:number,y:number}} b background px */
export function bgToCrop(crop, b) {
  const s = crop.scale ?? 1;
  return { x: (b.x - crop.x) * s, y: (b.y - crop.y) * s };
}

/** @param {{dx?:number,dy?:number,scale?:number}} item  @param {{x:number,y:number}} b background px */
export function bgToMap(item, b) {
  const s = item.scale || 1;
  return { x: (item.dx ?? 0) + b.x * s, y: (item.dy ?? 0) + b.y * s };
}

/** @param {{dx?:number,dy?:number,scale?:number}} item  @param {{x:number,y:number}} m map units */
export function mapToBg(item, m) {
  const s = item.scale || 1;
  return { x: (m.x - (item.dx ?? 0)) / s, y: (m.y - (item.dy ?? 0)) / s };
}

/** A crop pixel of the zoomed review, in map units of the item it belongs to. */
export function cropToMap(item, crop, p) {
  return bgToMap(item, cropToBg(crop, p));
}

/** A map-unit corner, in crop pixels of the given crop. */
export function mapToCrop(item, crop, m) {
  return bgToCrop(crop, mapToBg(item, m));
}

/**
 * The divisions between an item's graves, as segments in background px. The corners are start
 * oriented: c0-c1 and c3-c2 are the long sides, from the start to the end of the row. A division
 * sits where the cumulative share of the widths ends; only ratios of the widths are used.
 *
 * @param {{ corners?: {x:number,y:number}[], widths?: (string|number)[] }} item
 * @param {{dx?:number,dy?:number,scale?:number}} geo
 * @returns {{ a: {x:number,y:number}, b: {x:number,y:number} }[]}
 */
export function graveLinesOf(item, geo) {
  const widths = (item.widths ?? []).map(Number).filter((w) => Number.isFinite(w) && w > 0);
  if (widths.length < 2 || item.corners?.length !== 4) return [];
  let [c0, c1, c2, c3] = item.corners.map((p) => mapToBg(geo, p));
  // The divisions run along the long sides. Start-oriented corners have c0-c1 long; an unknown start
  // may not, so the pair that is longer is used.
  const len = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
  if (len(c1, c2) + len(c3, c0) > len(c0, c1) + len(c2, c3)) {
    [c0, c1, c2, c3] = [c1, c2, c3, c0];
  }
  const total = widths.reduce((a, w) => a + w, 0);
  const lines = [];
  let acc = 0;
  for (let k = 0; k < widths.length - 1; k += 1) {
    acc += widths[k];
    const f = acc / total;
    lines.push({
      a: { x: c0.x + (c1.x - c0.x) * f, y: c0.y + (c1.y - c0.y) * f },
      b: { x: c3.x + (c2.x - c3.x) * f, y: c3.y + (c2.y - c3.y) * f },
    });
  }
  return lines;
}

/**
 * The index of the point nearest to `target`. A row's corners can come back in another order after
 * a measurement, so a handle must find its item corner by position, never by index.
 *
 * @param {{x:number,y:number}[]} points
 * @param {{x:number,y:number}} target
 * @returns {number}
 */
export function nearestCorner(points, target) {
  let best = 0;
  let bestD = Infinity;
  points.forEach((p, j) => {
    const d = Math.hypot(p.x - target.x, p.y - target.y);
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  });
  return best;
}
