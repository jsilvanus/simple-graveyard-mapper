/**
 * SVG Diff Engine
 *
 * Compares two SVG strings and produces a list of element-level changes.
 * Used to convert full SVG edits into atomic operation records for the edit log.
 *
 * Example:
 *   const diffs = computeDiff(oldSvg, newSvg);
 *   // Returns: [
 *   //   { operation: 'create', elementId: 'section-5', elementType: 'section', ... },
 *   //   { operation: 'move', elementId: 'row-10', elementType: 'grave_row', ... },
 *   //   ...
 *   // ]
 */

import { DOMParser } from '@xmldom/xmldom';

/**
 * Extract geometry for different SVG element types.
 * Returns object with shape-specific coordinates.
 *
 * @param {Element} element SVG element
 * @returns {Object | null} Geometry object or null if no geometry found
 */
function extractGeometry(element) {
  const tagName = element.tagName.toLowerCase();

  switch (tagName) {
    case 'circle': {
      return {
        cx: parseFloat(element.getAttribute('cx') || 0),
        cy: parseFloat(element.getAttribute('cy') || 0),
        r: parseFloat(element.getAttribute('r') || 0),
      };
    }

    case 'rect': {
      return {
        x: parseFloat(element.getAttribute('x') || 0),
        y: parseFloat(element.getAttribute('y') || 0),
        width: parseFloat(element.getAttribute('width') || 0),
        height: parseFloat(element.getAttribute('height') || 0),
      };
    }

    case 'ellipse': {
      return {
        cx: parseFloat(element.getAttribute('cx') || 0),
        cy: parseFloat(element.getAttribute('cy') || 0),
        rx: parseFloat(element.getAttribute('rx') || 0),
        ry: parseFloat(element.getAttribute('ry') || 0),
      };
    }

    case 'line': {
      return {
        x1: parseFloat(element.getAttribute('x1') || 0),
        y1: parseFloat(element.getAttribute('y1') || 0),
        x2: parseFloat(element.getAttribute('x2') || 0),
        y2: parseFloat(element.getAttribute('y2') || 0),
      };
    }

    case 'polygon':
    case 'polyline': {
      return {
        points: parsePoints(element.getAttribute('points') || ''),
      };
    }

    case 'path': {
      return {
        d: element.getAttribute('d') || '',
      };
    }

    case 'text': {
      return {
        x: parseFloat(element.getAttribute('x') || 0),
        y: parseFloat(element.getAttribute('y') || 0),
        content: element.textContent || '',
      };
    }

    case 'g': {
      return {
        transform: element.getAttribute('transform') || '',
      };
    }

    default: {
      // Try generic x/y for unknown elements
      const x = element.getAttribute('x');
      const y = element.getAttribute('y');
      if (x !== null || y !== null) {
        return {
          x: parseFloat(x || 0),
          y: parseFloat(y || 0),
        };
      }
      return null;
    }
  }
}

/**
 * Parse SVG points attribute (e.g., "0,0 100,0 100,100 0,100")
 * Returns array of [x, y] pairs.
 *
 * @param {string} pointsStr SVG points string
 * @returns {Array<Array<number>>} Array of coordinate pairs
 */
function parsePoints(pointsStr) {
  if (!pointsStr) return [];
  return pointsStr
    .trim()
    .split(/\s+/)
    .map((point) => {
      const [x, y] = point.split(',').map((v) => parseFloat(v));
      return [x, y];
    });
}

/**
 * Extract presentation attributes (style, fill, stroke, etc.)
 * Returns object with all non-geometry attributes.
 *
 * @param {Element} element SVG element
 * @returns {Object} Attributes object (excludes id and geometry attrs)
 */
function extractAttributes(element) {
  const attrs = {};
  const ignoreAttrs = new Set([
    'id',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'width',
    'height',
    'points',
    'd',
    'transform', // for groups
  ]);

  for (let i = 0; i < element.attributes.length; i++) {
    const attr = element.attributes[i];
    if (!ignoreAttrs.has(attr.name)) {
      attrs[attr.name] = attr.value;
    }
  }

  return Object.keys(attrs).length > 0 ? attrs : null;
}

/**
 * Determine if two values are approximately equal (for floating point comparison)
 *
 * @param {number} a First value
 * @param {number} b Second value
 * @param {number} tolerance Tolerance (default 0.01)
 * @returns {boolean} True if approximately equal
 */
function approxEqual(a, b, tolerance = 0.01) {
  return Math.abs(a - b) < tolerance;
}

/**
 * Compare two geometry objects for equality
 *
 * @param {Object} geom1 First geometry
 * @param {Object} geom2 Second geometry
 * @returns {boolean} True if geometries are equal
 */
function geometryEqual(geom1, geom2) {
  if (!geom1 && !geom2) return true;
  if (!geom1 || !geom2) return false;

  // Handle points array
  if (Array.isArray(geom1.points) && Array.isArray(geom2.points)) {
    if (geom1.points.length !== geom2.points.length) return false;
    return geom1.points.every((p1, i) => {
      const p2 = geom2.points[i];
      return approxEqual(p1[0], p2[0]) && approxEqual(p1[1], p2[1]);
    });
  }

  // Handle numeric properties
  for (const key of Object.keys(geom1)) {
    if (typeof geom1[key] === 'number') {
      if (!approxEqual(geom1[key], geom2[key] || 0)) return false;
    } else if (typeof geom1[key] === 'string') {
      if (geom1[key] !== geom2[key]) return false;
    }
  }

  return true;
}

/**
 * Compare two attribute objects for equality
 *
 * @param {Object} attrs1 First attributes
 * @param {Object} attrs2 Second attributes
 * @returns {boolean} True if attributes are equal
 */
function attributesEqual(attrs1, attrs2) {
  if (!attrs1 && !attrs2) return true;
  if (!attrs1 || !attrs2) return false;
  if (Object.keys(attrs1).length !== Object.keys(attrs2).length) return false;
  return Object.entries(attrs1).every(([key, val]) => attrs2[key] === val);
}

/**
 * Determine operation type between old and new element
 *
 * @param {Object} oldGeom Old element geometry
 * @param {Object} newGeom New element geometry
 * @param {Object} oldAttrs Old element attributes
 * @param {Object} newAttrs New element attributes
 * @returns {string} Operation: 'create', 'update', 'move', or null if unchanged
 */
function determineOperation(oldGeom, newGeom, oldAttrs, newAttrs) {
  // Check geometry change
  const geomChanged = !geometryEqual(oldGeom, newGeom);
  const attrsChanged = !attributesEqual(oldAttrs, newAttrs);

  if (!geomChanged && !attrsChanged) return null; // No change

  if (geomChanged && !attrsChanged) {
    // Only geometry changed - this is a "move" or "resize"
    return 'move';
  }

  if (!geomChanged && attrsChanged) {
    // Only attributes changed - this is an "update" (color, style, etc)
    return 'update';
  }

  // Both changed - report as update (more general)
  return 'update';
}

/**
 * Infer element type from tag name and attributes
 *
 * @param {string} tagName SVG tag name
 * @param {Element} element DOM element
 * @returns {string} Element type (section, grave_row, grave, feature, etc)
 */
function inferElementType(tagName, element) {
  const dataType = element.getAttribute('data-type');
  if (dataType) return dataType;

  // Map tag names to types
  const idStr = element.getAttribute('id') || '';
  if (idStr.includes('section')) return 'section';
  if (idStr.includes('row')) return 'grave_row';
  if (idStr.includes('grave')) return 'grave';
  if (idStr.includes('feature')) return 'feature';
  if (idStr.includes('line')) return 'line';

  return tagName; // Fallback to tag name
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
 * Build a map of elements by ID for quick lookup
 *
 * @param {Document} doc DOM document
 * @returns {Map<string, Element>} Map of element ID to element
 */
function buildElementMap(doc) {
  const map = new Map();

  function traverse(node) {
    if (node.nodeType === 1) {
      // Element node
      const id = node.getAttribute('id');
      if (id) {
        map.set(id, node);
      }
      for (let i = 0; i < node.childNodes.length; i++) {
        traverse(node.childNodes[i]);
      }
    }
  }

  traverse(doc.documentElement);
  return map;
}

/**
 * Main function: Compute differences between two SVGs
 *
 * @param {string} oldSvg Old SVG string
 * @param {string} newSvg New SVG string
 * @returns {Array<Object>} Array of diffs, each with:
 *   - operation: 'create' | 'update' | 'delete' | 'move'
 *   - elementId: string
 *   - elementType: string
 *   - oldGeometry: Object | null
 *   - newGeometry: Object | null
 *   - oldAttributes: Object | null
 *   - newAttributes: Object | null
 */
export function computeDiff(oldSvg, newSvg) {
  const diffs = [];

  const oldDoc = parseSvg(oldSvg);
  const newDoc = parseSvg(newSvg);

  if (!oldDoc || !newDoc) {
    console.warn('Failed to parse one or both SVGs');
    return diffs;
  }

  const oldElements = buildElementMap(oldDoc);
  const newElements = buildElementMap(newDoc);
  const processedIds = new Set();

  // 1. Find updates and deletes (iterate old elements)
  for (const [elementId, oldElement] of oldElements) {
    processedIds.add(elementId);

    const newElement = newElements.get(elementId);

    if (!newElement) {
      // Element deleted
      const oldGeometry = extractGeometry(oldElement);
      const oldAttributes = extractAttributes(oldElement);
      const elementType = inferElementType(oldElement.tagName.toLowerCase(), oldElement);

      diffs.push({
        operation: 'delete',
        elementId,
        elementType,
        oldGeometry,
        newGeometry: null,
        oldAttributes,
        newAttributes: null,
      });
    } else {
      // Element exists in both - check for changes
      const oldGeometry = extractGeometry(oldElement);
      const newGeometry = extractGeometry(newElement);
      const oldAttributes = extractAttributes(oldElement);
      const newAttributes = extractAttributes(newElement);

      const operation = determineOperation(oldGeometry, newGeometry, oldAttributes, newAttributes);

      if (operation) {
        const elementType = inferElementType(oldElement.tagName.toLowerCase(), oldElement);

        diffs.push({
          operation,
          elementId,
          elementType,
          oldGeometry,
          newGeometry,
          oldAttributes,
          newAttributes,
        });
      }
    }
  }

  // 2. Find creates (iterate new elements, skip already processed)
  for (const [elementId, newElement] of newElements) {
    if (!processedIds.has(elementId)) {
      const newGeometry = extractGeometry(newElement);
      const newAttributes = extractAttributes(newElement);
      const elementType = inferElementType(newElement.tagName.toLowerCase(), newElement);

      diffs.push({
        operation: 'create',
        elementId,
        elementType,
        oldGeometry: null,
        newGeometry,
        oldAttributes: null,
        newAttributes,
      });
    }
  }

  return diffs;
}

/**
 * Utility: Format diff for logging/debugging
 *
 * @param {Object} diff Single diff object
 * @returns {string} Human-readable description
 */
export function formatDiff(diff) {
  const { operation, elementId, elementType, oldGeometry, newGeometry } = diff;

  switch (operation) {
    case 'create':
      return `CREATE ${elementType} ${elementId}`;
    case 'delete':
      return `DELETE ${elementType} ${elementId}`;
    case 'move':
      return `MOVE ${elementType} ${elementId} from ${JSON.stringify(oldGeometry)} to ${JSON.stringify(newGeometry)}`;
    case 'update':
      return `UPDATE ${elementType} ${elementId}`;
    default:
      return `UNKNOWN ${operation} ${elementId}`;
  }
}
