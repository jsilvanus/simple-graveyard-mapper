/**
 * Conversions between the three spaces a row's corner lives in during the AI review:
 *
 * - crop pixels: the image the model was shown, drawn at the crop's `scale` (a find image is half size);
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
