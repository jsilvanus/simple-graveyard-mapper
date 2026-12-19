/**
 * Type conversion commands for graveyard mapper elements. Allows converting:
 * - Polygon types to other polygon types (building, area, section, row, note)
 * - Polyline types to other polyline types (road, pathway)
 * Full undo/redo support with geometry and attribute preservation.
 */

import { KIND_LAYER, SVG_NAMESPACE } from '../../../shared/svg/schema.js';

/**
 * Capture element state for undo.
 * @param {Element} element
 * @returns {any}
 */
function captureElementState(element) {
  const state = {
    id: element.getAttribute('id'),
    kind: element.getAttribute('data-kind'),
    layer: element.parentNode?.getAttribute('data-layer'),
    tag: element.tagName.toLowerCase(),
    points: element.getAttribute('points') || null,
    d: element.getAttribute('d') || null,
    cx: element.getAttribute('cx') || null,
    cy: element.getAttribute('cy') || null,
    r: element.getAttribute('r') || null,
    attributes: {},
  };

  for (const attr of element.attributes) {
    if (attr.name.startsWith('data-')) {
      state.attributes[attr.name] = attr.value;
    }
  }

  return state;
}

/**
 * Restore element to a previous state.
 * @param {Element} element
 * @param {any} state
 */
function restoreElementState(element, state) {
  if (state.points) element.setAttribute('points', state.points);
  if (state.d) element.setAttribute('d', state.d);
  if (state.cx) element.setAttribute('cx', state.cx);
  if (state.cy) element.setAttribute('cy', state.cy);
  if (state.r) element.setAttribute('r', state.r);

  for (const [name, value] of Object.entries(state.attributes)) {
    element.setAttribute(name, value);
  }
}

/**
 * Generate UUID v4.
 * @returns {string}
 */
function generateUUID() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Convert element to another polygon type.
 * Valid targets: building, area, section, row, note
 * @param {any} doc
 * @param {string} elementId
 * @param {string} kind - Target feature kind
 * @param {string} [featureId] - UUID for new feature
 * @returns {{ label: string, do: (doc: any) => void, undo: (doc: any) => void }}
 */
export function convertToPolygonTypeCommand(doc, elementId, kind, featureId = null) {
  const validTypes = ['building', 'area', 'section', 'row', 'note'];
  if (!validTypes.includes(kind)) {
    throw new Error(`Invalid polygon type: ${kind}`);
  }

  let element = null;
  let previousState = null;
  let previousParent = null;
  let previousIndex = null;
  let newId = featureId || generateUUID();

  return {
    label: `Convert to ${kind}`,
    do(target) {
      element = target.getElementById(elementId);
      if (!element) throw new Error('Element not found');

      previousState = captureElementState(element);
      previousParent = element.parentNode;
      previousIndex = Array.from(previousParent.children).indexOf(element);

      const targetLayer = KIND_LAYER[kind];
      let layer = target.querySelector(`[data-layer="${targetLayer}"]`);
      if (!layer) {
        layer = target.createElementNS(SVG_NAMESPACE, 'g');
        layer.setAttribute('data-layer', targetLayer);
        target.appendChild(layer);
      }

      // Clear geometry-unrelated data attributes
      for (const attr of Array.from(element.attributes)) {
        const name = attr.name;
        if (
          name.startsWith('data-') &&
          !['data-color', 'data-midline', 'data-shape-points', 'data-curve-edges'].includes(name)
        ) {
          element.removeAttribute(name);
        }
      }

      // Set new kind and handle type-specific attributes
      element.setAttribute('data-kind', kind);

      if (kind === 'note' || kind === 'area' || kind === 'building') {
        element.setAttribute('data-feature', newId);
      } else if (kind === 'section') {
        element.setAttribute('data-section', 'NewSection');
      } else if (kind === 'row') {
        element.setAttribute('data-section', 'NewSection');
        element.setAttribute('data-line', '1');
        element.setAttribute('data-side', 'single');
      }

      // Preserve color for notes and features
      if (
        !element.hasAttribute('data-color') &&
        (kind === 'note' || kind === 'area' || kind === 'building')
      ) {
        element.setAttribute('data-color', '#85C1E2');
      }

      // Move to target layer if needed
      if (previousParent.getAttribute('data-layer') !== targetLayer) {
        layer.appendChild(element);
      }
    },
    undo(target) {
      element = target.getElementById(elementId);
      if (!element) return;
      restoreElementState(element, previousState);
      if (previousParent && previousIndex !== null) {
        previousParent.insertBefore(element, previousParent.children[previousIndex]);
      }
    },
  };
}

/**
 * Convert element to another polyline type (road or pathway).
 * @param {any} doc
 * @param {string} elementId
 * @param {string} kind - Target kind: 'road' or 'pathway'
 * @returns {{ label: string, do: (doc: any) => void, undo: (doc: any) => void }}
 */
export function convertToPolylineTypeCommand(doc, elementId, kind) {
  if (!['road', 'pathway'].includes(kind)) {
    throw new Error(`Invalid polyline type: ${kind}`);
  }

  let element = null;
  let previousState = null;
  let previousParent = null;
  let previousIndex = null;

  return {
    label: `Convert to ${kind}`,
    do(target) {
      element = target.getElementById(elementId);
      if (!element) throw new Error('Element not found');

      previousState = captureElementState(element);
      previousParent = element.parentNode;
      previousIndex = Array.from(previousParent.children).indexOf(element);

      const targetLayer = KIND_LAYER[kind];
      let layer = target.querySelector(`[data-layer="${targetLayer}"]`);
      if (!layer) {
        layer = target.createElementNS(SVG_NAMESPACE, 'g');
        layer.setAttribute('data-layer', targetLayer);
        target.appendChild(layer);
      }

      // Clear data attributes except color/midline
      for (const attr of Array.from(element.attributes)) {
        const name = attr.name;
        if (name.startsWith('data-') && !['data-color', 'data-midline'].includes(name)) {
          element.removeAttribute(name);
        }
      }

      element.setAttribute('data-kind', kind);

      // Move to target layer if needed
      if (previousParent.getAttribute('data-layer') !== targetLayer) {
        layer.appendChild(element);
      }
    },
    undo(target) {
      element = target.getElementById(elementId);
      if (!element) return;
      restoreElementState(element, previousState);
      if (previousParent && previousIndex !== null) {
        previousParent.insertBefore(element, previousParent.children[previousIndex]);
      }
    },
  };
}
