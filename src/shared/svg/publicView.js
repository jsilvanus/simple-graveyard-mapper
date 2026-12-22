import { GRAVE_SHAPE_LAYER } from './graveShapes.js';
import { parse, serialize } from './parse.js';
import { attr, walkElements } from './xml.js';
import { addDerivedRoadSurfaces } from './roadGeometry.js';

/**
 * Builds the public copy of a map. The input document is not changed.
 *
 * - The `graves` layer is always removed, and so is any element with
 *   `data-kind="grave"` anywhere else.
 * - `data-grave` and `data-slot` are removed from every remaining element.
 * - Grave shapes are always kept.
 * - Layers are kept only when named in `layers`. Without `layers`, every layer
 *   except `graves` (and `background`, see below) is kept.
 * - The `background` layer is kept only when `includeBackground` is true.
 *
 * @param {any} doc
 * @param {{ layers?: string[], includeBackground?: boolean }} [options]
 * @returns {any} a new Document
 */
export function publicView(doc, { layers, includeBackground = false } = {}) {
  const copy = parse(serialize(doc));
  const root = copy.documentElement;

  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType !== 1) continue;
    const layer = attr(child, 'data-layer');
    if (layer === null) continue;
    let keep;
    if (layer === 'graves') keep = false;
    else if (layer === 'background') keep = includeBackground;
    // Grave shapes always go with the map: the stepped search needs them, and
    // visitors do not pick them as a layer.
    else if (layer === GRAVE_SHAPE_LAYER) keep = true;
    else keep = !layers || layers.includes(layer);
    if (!keep) root.removeChild(child);
  }

  const all = Array.from(walkElements(root));
  for (const el of all) {
    if (attr(el, 'data-kind') === 'grave' && el.parentNode) {
      el.parentNode.removeChild(el);
    }
  }
  for (const el of all) {
    el.removeAttribute('data-grave');
    el.removeAttribute('data-slot');
    el.removeAttribute('data-note');
  }
  return addDerivedRoadSurfaces(copy);
}
