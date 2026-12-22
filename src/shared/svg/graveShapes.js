import { rowGraves } from './graveLayout.js';
import { placeRange } from './placeRange.js';
import { attr, walkElements } from './xml.js';

/**
 * Derived grave shapes in the published map.
 *
 * At publish time each grave polygon is written into a layer of its own, so the
 * visitor's stepped search can highlight the shape of the located grave. A
 * shape holds only geometry and the section, line and place numbers, which are
 * already public through the locate API. It holds no personal data.
 *
 * The polygons come from `layoutFn`, the same function the editor uses to draw
 * graves, so the published shape matches what staff see. Keeping the function
 * outside this module lets the numbering rules change in one place.
 */

export const GRAVE_SHAPE_LAYER = 'grave-shapes';
const GRAVE_SHAPE_KIND = 'grave-shape';
const DECIMALS = 2;

/**
 * Removes any grave-shape layer from the document, in place.
 * @param {any} doc
 */
export function removeGraveShapes(doc) {
  const root = doc.documentElement;
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 1 && attr(child, 'data-layer') === GRAVE_SHAPE_LAYER) {
      root.removeChild(child);
    }
  }
}

/**
 * Adds a grave-shape layer to the document, in place. Documents that already
 * have one get it replaced. Without `layoutFn` nothing is added, so maps that
 * are published without shapes stay as they are.
 *
 * `layoutFn(row)` receives each line row element (`data-kind` line or row with
 * a `data-grave-count`) and returns `[{ place, points }]`, where `place` is the
 * absolute place number and `points` is a polygon `{x, y}[]`.
 *
 * @param {any} doc
 * @param {((row: any) => Array<{ place: number, points: Array<{x: number, y: number}> }>) | null | undefined} layoutFn
 * @returns {number} the number of shapes added
 */
export function addGraveShapes(doc, layoutFn) {
  removeGraveShapes(doc);
  if (typeof layoutFn !== 'function') return 0;

  const root = doc.documentElement;
  const layer = doc.createElementNS(root.namespaceURI, 'g');
  layer.setAttribute('id', GRAVE_SHAPE_LAYER);
  layer.setAttribute('data-layer', GRAVE_SHAPE_LAYER);
  layer.setAttribute('data-name', 'Grave shapes');
  layer.setAttribute('data-visible-default', 'true');
  root.appendChild(layer);

  let count = 0;
  for (const row of walkElements(root)) {
    const kind = attr(row, 'data-kind');
    if (kind !== 'line' && kind !== 'row') continue;
    if (attr(row, 'data-grave-count') === null) continue;
    const section = attr(row, 'data-section');
    const line = attr(row, 'data-line');
    for (const shape of layoutFn(row)) {
      if (!shape || !Number.isInteger(shape.place) || shape.points.length < 3) continue;
      const el = doc.createElementNS(root.namespaceURI, 'polygon');
      el.setAttribute('data-kind', GRAVE_SHAPE_KIND);
      el.setAttribute('data-section', section ?? '');
      el.setAttribute('data-line', line ?? '');
      el.setAttribute('data-place', String(shape.place));
      el.setAttribute('points', formatPoints(shape.points));
      layer.appendChild(el);
      count++;
    }
  }
  return count;
}

function formatPoints(points) {
  return points.map((p) => `${p.x.toFixed(DECIMALS)},${p.y.toFixed(DECIMALS)}`).join(' ');
}

/**
 * The layout that publishing uses: each grave of a line row, with its absolute
 * place number. Built on `rowGraves`, which numbers every piece of a split row
 * from its own first place.
 *
 * @param {any} row a line element
 * @returns {Array<{ place: number, points: Array<{x: number, y: number}> }>}
 */
export function publishedGraveLayout(row) {
  const range = placeRange(row);
  if (!range) return [];
  return rowGraves(row).map((grave) => ({
    place: range.from + grave.placeIndex,
    points: grave.points,
  }));
}
