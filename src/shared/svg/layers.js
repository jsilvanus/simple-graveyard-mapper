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
