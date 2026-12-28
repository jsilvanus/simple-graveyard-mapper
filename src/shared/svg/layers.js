import { LAYER_KINDS } from './schema.js';

/**
 * The layer group called `layerName`, created at the end of the layer list
 * when the document does not have it yet. Drawn shapes must never sit
 * directly under <svg>, so callers use this instead of appending to the root.
 *
 * @param {any} doc
 * @param {string} layerName
 * @returns {any} the layer group
 */
export function ensureLayer(doc, layerName) {
  const root = doc.documentElement;
  for (const node of root.childNodes) {
    if (node.nodeType === 1 && node.getAttribute('data-layer') === layerName) return node;
  }
  const layer = doc.createElementNS(root.namespaceURI, 'g');
  layer.setAttribute('data-layer', layerName);
  layer.setAttribute('data-name', layerName);
  layer.setAttribute('data-visible-default', 'true');
  const order = LAYER_KINDS.indexOf(layerName);
  layer.setAttribute('data-sort', String(order >= 0 ? order : LAYER_KINDS.length));
  root.appendChild(layer);
  return layer;
}

/**
 * Creates every layer the document lacks, in the drawing order of LAYER_KINDS (the
 * background first). A map that came from a file may hold only some layers, and
 * adding to a missing one would fail.
 *
 * @param {any} doc
 */
export function ensureAllLayers(doc) {
  const root = doc.documentElement;
  const layers = () =>
    [...root.childNodes].filter((n) => n.nodeType === 1 && n.getAttribute('data-layer'));
  for (const [order, name] of LAYER_KINDS.entries()) {
    if (layers().some((n) => n.getAttribute('data-layer') === name)) continue;
    const later = layers().find((n) => LAYER_KINDS.indexOf(n.getAttribute('data-layer')) > order);
    const layer = ensureLayer(doc, name);
    if (later) root.insertBefore(layer, later);
  }
}
