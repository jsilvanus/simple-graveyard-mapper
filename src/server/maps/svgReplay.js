/**
 * SVG Edit Replay Engine
 *
 * Applies a series of edit log entries to a base SVG to reconstruct
 * the working copy state. Used during load to replay edits on the base
 * snapshot, and during conflict detection to check for edit conflicts.
 *
 * Example:
 *   const edits = [
 *     { operation: 'create', elementId: 'row-5', elementType: 'grave_row',
 *       newGeometry: { points: [[0,0], [100,0], [100,100], [0,100]] },
 *       newAttributes: { fill: 'white' } },
 *     { operation: 'update', elementId: 'row-5',
 *       oldAttributes: { fill: 'white' },
 *       newAttributes: { fill: 'lightgray' } },
 *   ];
 *   const result = replayEdits(baseSvg, edits);
 *   // result.svg is the reconstructed SVG with all edits applied
 */

import { ensureLayer } from '../../shared/svg/layers.js';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

/**
 * Serialize geometry object back to SVG attributes
 *
 * @param {string} elementType SVG element type
 * @param {Object} geometry Geometry object
 * @returns {Object} Map of attribute names to values
 */
function geometryToAttributes(elementType, geometry) {
  if (!geometry) return {};

  const attrs = {};

  switch (elementType.toLowerCase()) {
    case 'circle': {
      if (geometry.cx !== undefined) attrs.cx = geometry.cx.toString();
      if (geometry.cy !== undefined) attrs.cy = geometry.cy.toString();
      if (geometry.r !== undefined) attrs.r = geometry.r.toString();
      break;
    }

    case 'rect': {
      if (geometry.x !== undefined) attrs.x = geometry.x.toString();
      if (geometry.y !== undefined) attrs.y = geometry.y.toString();
      if (geometry.width !== undefined) attrs.width = geometry.width.toString();
      if (geometry.height !== undefined) attrs.height = geometry.height.toString();
      break;
    }

    case 'ellipse': {
      if (geometry.cx !== undefined) attrs.cx = geometry.cx.toString();
      if (geometry.cy !== undefined) attrs.cy = geometry.cy.toString();
      if (geometry.rx !== undefined) attrs.rx = geometry.rx.toString();
      if (geometry.ry !== undefined) attrs.ry = geometry.ry.toString();
      break;
    }

    case 'line': {
      if (geometry.x1 !== undefined) attrs.x1 = geometry.x1.toString();
      if (geometry.y1 !== undefined) attrs.y1 = geometry.y1.toString();
      if (geometry.x2 !== undefined) attrs.x2 = geometry.x2.toString();
      if (geometry.y2 !== undefined) attrs.y2 = geometry.y2.toString();
      break;
    }

    case 'polygon':
    case 'polyline': {
      if (Array.isArray(geometry.points)) {
        attrs.points = geometry.points.map((p) => `${p[0]},${p[1]}`).join(' ');
      }
      break;
    }

    case 'path': {
      if (geometry.d !== undefined) attrs.d = geometry.d;
      break;
    }

    case 'text': {
      if (geometry.x !== undefined) attrs.x = geometry.x.toString();
      if (geometry.y !== undefined) attrs.y = geometry.y.toString();
      break;
    }

    case 'g': {
      // An empty transform is no transform: never write transform="" into the drawing.
      if (geometry.transform) attrs.transform = geometry.transform;
      break;
    }

    default:
      if (geometry.x !== undefined) attrs.x = geometry.x.toString();
      if (geometry.y !== undefined) attrs.y = geometry.y.toString();
  }

  return attrs;
}

/**
 * Find element by ID in DOM (recursive helper)
 *
 * @param {Element} node Current node
 * @param {string} elementId ID to find
 * @returns {Element | null} Element or null if not found
 */
function findElementById(node, elementId) {
  if (node.nodeType !== 1) return null; // Not an element

  if (node.getAttribute('id') === elementId) {
    return node;
  }

  for (let i = 0; i < node.childNodes.length; i++) {
    const result = findElementById(node.childNodes[i], elementId);
    if (result) return result;
  }

  return null;
}

function resolveSvgTagName(elementType, geometry, existingElement = null) {
  if (existingElement?.nodeName) return existingElement.nodeName;
  const normalized = String(elementType || '').toLowerCase();
  if (
    ['circle', 'rect', 'ellipse', 'line', 'polygon', 'polyline', 'path', 'text', 'g'].includes(
      normalized,
    )
  ) {
    return normalized;
  }
  // The geometry says which tag it came from (see extractGeometry in svgDiff.js).
  if (Array.isArray(geometry?.points)) return 'polygon';
  if (geometry?.d !== undefined) return 'path';
  if (geometry?.rx !== undefined || geometry?.ry !== undefined) return 'ellipse';
  if (geometry?.r !== undefined) return 'circle';
  if (geometry?.x1 !== undefined) return 'line';
  if (geometry?.width !== undefined) return 'rect';
  if (normalized === 'circle' || normalized === 'tree' || normalized === 'statue') return 'circle';
  return 'polygon';
}

/**
 * Create SVG element from edit record
 *
 * @param {Document} doc DOM document
 * @param {string} elementId Element ID
 * @param {string} elementType Element type (tag name)
 * @param {Object} newGeometry Geometry to apply
 * @param {Object} newAttributes Attributes to apply
 * @returns {Element} New element
 */
function createElement(doc, elementId, elementType, newGeometry, newAttributes) {
  const tagName = resolveSvgTagName(elementType, newGeometry);
  const elem = doc.createElement(tagName);
  elem.setAttribute('id', elementId);

  // Apply geometry, by the tag the element is created with (never by a type read from its id).
  const geomAttrs = geometryToAttributes(tagName, newGeometry);
  Object.entries(geomAttrs).forEach(([name, value]) => {
    elem.setAttribute(name, value);
  });

  // Apply attributes
  if (newAttributes) {
    Object.entries(newAttributes).forEach(([name, value]) => {
      elem.setAttribute(name, value);
    });
  }

  return elem;
}

/**
 * Apply CREATE operation: Add new element to SVG
 *
 * @param {Document} doc DOM document
 * @param {string} elementId Element ID
 * @param {string} elementType Element type
 * @param {Object} newGeometry Geometry to apply
 * @param {Object} newAttributes Attributes to apply
 * @returns {boolean} True if successful
 */
function applyCreate(doc, elementId, elementType, newGeometry, newAttributes) {
  // Don't create if element already exists
  if (findElementById(doc.documentElement, elementId)) {
    console.warn(`Cannot create ${elementId}: already exists`);
    return false;
  }

  const elem = createElement(doc, elementId, elementType, newGeometry, newAttributes);
  const kind = newAttributes?.['data-kind'];
  let layerName = null;
  if (kind === 'section') layerName = 'sections';
  else if (kind === 'line') layerName = 'lines';
  else if (kind === 'grave') layerName = 'graves';
  else if (kind === 'building') layerName = 'buildings';
  else if (kind === 'road') layerName = 'roads';
  else if (kind === 'pathway') layerName = 'pathways';
  else if (kind === 'area') layerName = 'areas';
  else if (kind === 'tree') layerName = 'trees';
  else if (kind === 'statue') layerName = 'statues';
  else if (kind === 'feature') layerName = 'buildings';
  else if (elementId.startsWith('s-')) layerName = 'sections';
  else if (elementId.startsWith('l-')) layerName = 'lines';
  else if (elementId.startsWith('g-')) layerName = 'graves';

  // Background pictures and tilesets go into the background layer, not under <svg>.
  if (
    !layerName &&
    (newAttributes?.['data-tileset'] != null || newAttributes?.['data-asset'] != null)
  ) {
    layerName = 'background';
  }
  if (layerName) {
    // A missing layer is created, so a new shape never lands directly under <svg>.
    ensureLayer(doc, layerName).appendChild(elem);
    return true;
  }
  doc.documentElement.appendChild(elem);
  return true;
}

/**
 * Apply DELETE operation: Remove element from SVG
 *
 * @param {Document} doc DOM document
 * @param {string} elementId Element ID
 * @returns {boolean} True if successful
 */
function applyDelete(doc, elementId) {
  const elem = findElementById(doc.documentElement, elementId);
  if (!elem) {
    console.warn(`Cannot delete ${elementId}: not found`);
    return false;
  }

  elem.parentNode.removeChild(elem);
  return true;
}

/**
 * Apply MOVE operation: Update element geometry
 *
 * @param {Document} doc DOM document
 * @param {string} elementId Element ID
 * @param {string} elementType Element type
 * @param {Object} newGeometry Geometry to apply
 * @returns {boolean} True if successful
 */
function applyMove(doc, elementId, elementType, newGeometry) {
  const elem = findElementById(doc.documentElement, elementId);
  if (!elem) {
    console.warn(`Cannot move ${elementId}: not found`);
    return false;
  }
  elementType = resolveSvgTagName(elementType, newGeometry, elem);

  // Remove old geometry attributes before applying the new geometry.
  [
    'points',
    'd',
    'x',
    'y',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'width',
    'height',
    'x1',
    'y1',
    'x2',
    'y2',
    'transform',
  ].forEach((name) => elem.removeAttribute(name));

  // Apply new geometry attributes, by the element's own tag.
  const newGeomAttrs = geometryToAttributes(elem.nodeName, newGeometry);
  Object.entries(newGeomAttrs).forEach(([name, value]) => {
    elem.setAttribute(name, value);
  });

  return true;
}

/**
 * Apply UPDATE operation: Update element attributes
 *
 * @param {Document} doc DOM document
 * @param {string} elementId Element ID
 * @param {Object} newAttributes Attributes to apply
 * @returns {boolean} True if successful
 */
function applyUpdate(doc, elementId, elementType, newGeometry, oldAttributes, newAttributes) {
  const elem = findElementById(doc.documentElement, elementId);
  if (!elem) {
    console.warn(`Cannot update ${elementId}: not found`);
    return false;
  }

  if (newGeometry) {
    if (!applyMove(doc, elementId, elementType, newGeometry)) return false;
  }

  const attributes = newAttributes ?? {};
  const oldAttributeNames = oldAttributes ? Object.keys(oldAttributes) : [];
  const geometryAttributes = new Set([
    'points',
    'd',
    'x',
    'y',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'width',
    'height',
    'x1',
    'y1',
    'x2',
    'y2',
    'transform',
  ]);
  oldAttributeNames.forEach((name) => {
    if (name !== 'id' && !geometryAttributes.has(name) && attributes[name] === undefined) {
      elem.removeAttribute(name);
    }
  });

  if (attributes) {
    Object.entries(attributes).forEach(([name, value]) => {
      elem.setAttribute(name, value);
    });
  }

  return true;
}

/**
 * Parse SVG string to DOM
 *
 * @param {string} svgString SVG text
 * @returns {Document | null} Parsed DOM document or null if parse failed
 */
function parseSvg(svgString) {
  try {
    const parser = new DOMParser();
    return parser.parseFromString(svgString, 'text/xml');
  } catch (err) {
    console.error('Failed to parse SVG:', err.message);
    return null;
  }
}

/**
 * Serialize DOM to SVG string
 *
 * @param {Document} doc DOM document
 * @returns {string} SVG text
 */
function serializeSvg(doc) {
  const serializer = new XMLSerializer();
  return serializer.serializeToString(doc);
}

/**
 * Main function: Apply edit log to base SVG
 *
 * Replays a series of edits on a base SVG to reconstruct the working copy.
 * This is the inverse of computeDiff and is used to:
 * - Reconstruct working copy from base + edit log (on load)
 * - Check for conflicts (apply edits to get expected state, compare with actual)
 *
 * @param {string} baseSvg Base SVG string
 * @param {Array<Object>} edits Array of edit log entries, each with:
 *   - operation: 'create' | 'update' | 'delete' | 'move'
 *   - elementId: string
 *   - elementType: string
 *   - oldGeometry: Object | null
 *   - newGeometry: Object | null
 *   - oldAttributes: Object | null
 *   - newAttributes: Object | null
 * @returns {Object} Result object with:
 *   - svg: string (reconstructed SVG, or null if error)
 *   - errors: Array<string> (edit operations that failed)
 *   - success: boolean (true if all edits applied successfully)
 */
export function replayEdits(baseSvg, edits) {
  const doc = parseSvg(baseSvg);
  if (!doc) {
    return {
      svg: null,
      errors: ['Failed to parse base SVG'],
      success: false,
    };
  }

  const errors = [];

  for (const edit of edits) {
    const { operation, elementId, elementType, newGeometry, oldAttributes, newAttributes } = edit;

    let success = false;

    switch (operation) {
      case 'create':
        success = applyCreate(doc, elementId, elementType, newGeometry, newAttributes);
        break;

      case 'delete':
        success = applyDelete(doc, elementId);
        break;

      case 'move':
        success = applyMove(doc, elementId, elementType, newGeometry);
        break;

      case 'update':
        success = applyUpdate(
          doc,
          elementId,
          elementType,
          newGeometry,
          oldAttributes,
          newAttributes,
        );
        break;

      default:
        success = false;
        errors.push(`Unknown operation: ${operation}`);
    }

    if (!success) {
      errors.push(`Failed to apply ${operation} on ${elementId}`);
    }
  }

  const svg = serializeSvg(doc);

  return {
    svg,
    errors,
    success: errors.length === 0,
  };
}

/**
 * Utility: Reverse a diff to create undo edit
 *
 * @param {Object} diff Diff object from computeDiff
 * @returns {Object} Reverse edit (swaps old/new, inverts operation)
 */
export function reverseDiff(diff) {
  const {
    operation,
    elementId,
    elementType,
    oldGeometry,
    newGeometry,
    oldAttributes,
    newAttributes,
  } = diff;

  let reverseOp = operation;
  if (operation === 'create') reverseOp = 'delete';
  else if (operation === 'delete') reverseOp = 'create';

  return {
    operation: reverseOp,
    elementId,
    elementType,
    oldGeometry: newGeometry,
    newGeometry: oldGeometry,
    oldAttributes: newAttributes,
    newAttributes: oldAttributes,
  };
}
