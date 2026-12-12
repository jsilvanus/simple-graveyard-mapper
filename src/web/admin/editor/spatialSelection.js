/**
 * Spatial selection tool for exporting regions of the map.
 * Allows drawing rectangles and selecting all elements within bounds.
 * Supports Shift+click to add/remove selections (multi-select).
 */

/**
 * Create spatial selection manager.
 *
 * @param {SVGElement} svgElement - Main SVG canvas
 * @param {Object} options
 * @param {Function} options.onSelectionChange - Called with { bounds, selectedElements }
 * @param {Object} options.exportDialog - Optional export dialog to sync with
 * @returns {Object} Selection API
 */
export function createSpatialSelection(svgElement, options = {}) {
  const { onSelectionChange, exportDialog } = options;

  let isDrawing = false;
  let startPoint = null;
  let currentRect = null;
  let selectedBounds = null;
  let selectedElements = new Set();
  let overlayGroup = null;

  // Create overlay group for selection rectangle
  function ensureOverlay() {
    if (!overlayGroup) {
      overlayGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      overlayGroup.setAttribute('class', 'spatial-selection-overlay');
      overlayGroup.setAttribute('pointer-events', 'none');
      const layers = svgElement.querySelector('.overlay');
      if (layers) layers.appendChild(overlayGroup);
    }
    return overlayGroup;
  }

  // Draw selection rectangle
  function drawSelectionRect(start, end) {
    const overlay = ensureOverlay();
    overlay.innerHTML = '';

    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);

    if (width < 1 || height < 1) return null;

    // Draw semi-transparent rectangle
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', x);
    rect.setAttribute('y', y);
    rect.setAttribute('width', width);
    rect.setAttribute('height', height);
    rect.setAttribute('class', 'spatial-selection-rect');
    overlay.appendChild(rect);

    return { x, y, width, height };
  }

  // Check if element bounds intersect with rectangle
  function elementIntersectsRect(element, rectBounds) {
    try {
      const bbox = element.getBBox?.();
      if (!bbox) return false;

      return !(
        bbox.x + bbox.width < rectBounds.x ||
        bbox.x > rectBounds.x + rectBounds.width ||
        bbox.y + bbox.height < rectBounds.y ||
        bbox.y > rectBounds.y + rectBounds.height
      );
    } catch {
      return false;
    }
  }

  // Get all elements in selection bounds
  function getElementsInBounds(bounds) {
    const elements = new Set();
    const all = svgElement.querySelectorAll('[data-kind]');

    all.forEach((el) => {
      if (elementIntersectsRect(el, bounds)) {
        elements.add(el);
      }
    });

    return elements;
  }

  // Update selection with new elements
  function updateSelection(bounds, shiftKey) {
    const elementsInBounds = getElementsInBounds(bounds);

    if (shiftKey) {
      // Toggle selection (Shift+click)
      elementsInBounds.forEach((el) => {
        if (selectedElements.has(el)) {
          selectedElements.delete(el);
        } else {
          selectedElements.add(el);
        }
      });
    } else {
      // Replace selection
      selectedElements = elementsInBounds;
    }

    selectedBounds = bounds;
    updateVisualization();
    notifyChange();
  }

  // Update visual representation
  function updateVisualization() {
    const overlay = ensureOverlay();

    // Remove old highlights
    overlay.querySelectorAll('.spatial-selection-highlight').forEach((el) => el.remove());

    // Add highlights for selected elements
    selectedElements.forEach((el) => {
      const highlight = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      const bbox = el.getBBox?.();
      if (!bbox) return;

      highlight.setAttribute('x', bbox.x);
      highlight.setAttribute('y', bbox.y);
      highlight.setAttribute('width', bbox.width);
      highlight.setAttribute('height', bbox.height);
      highlight.setAttribute('class', 'spatial-selection-highlight');
      highlight.setAttribute('pointer-events', 'none');
      overlay.appendChild(highlight);
    });
  }

  // Notify about selection change
  function notifyChange() {
    if (onSelectionChange && selectedBounds) {
      onSelectionChange({
        bounds: selectedBounds,
        selectedElements: Array.from(selectedElements),
        count: selectedElements.size,
      });
    }

    // Also update export dialog if provided
    if (exportDialog && selectedBounds && selectedElements.size > 0) {
      exportDialog.updateAreaSelection(selectedBounds, selectedElements.size);
      // Dispatch event for other listeners
      document.dispatchEvent(
        new CustomEvent('areaSelectionChanged', {
          detail: {
            bounds: selectedBounds,
            count: selectedElements.size,
            selectedElements: Array.from(selectedElements),
          },
        }),
      );
    }
  }

  // Start drawing rectangle
  function handlePointerDown(e, vectorPoint) {
    if (e.button !== 0) return; // Only left button
    if (!isDrawing && !e.shiftKey) {
      isDrawing = true;
      startPoint = vectorPoint;
      ensureOverlay();
    }
  }

  // Update rectangle while dragging
  function handlePointerMove(e, vectorPoint) {
    if (isDrawing && startPoint) {
      currentRect = drawSelectionRect(startPoint, vectorPoint);
    }
  }

  // Complete selection
  function handlePointerUp(e, _vectorPoint) {
    if (isDrawing && currentRect) {
      updateSelection(currentRect, e.shiftKey);
      isDrawing = false;
      startPoint = null;
      currentRect = null;
    }
  }

  // Attach event listeners to SVG element
  svgElement.addEventListener('pointerdown', (e) => {
    const svg = e.target.closest('svg');
    if (svg) {
      const rect = svg.getBoundingClientRect();
      const v = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      handlePointerDown(e, v);
    }
  });

  svgElement.addEventListener('pointermove', (e) => {
    const svg = e.target.closest('svg');
    if (svg) {
      const rect = svg.getBoundingClientRect();
      const v = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      handlePointerMove(e, v);
    }
  });

  svgElement.addEventListener('pointerup', (e) => {
    const svg = e.target.closest('svg');
    if (svg) {
      const rect = svg.getBoundingClientRect();
      const v = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      handlePointerUp(e, v);
    }
  });

  // Public API
  return {
    // Get current selection
    getSelection() {
      return {
        bounds: selectedBounds,
        elements: Array.from(selectedElements),
        count: selectedElements.size,
      };
    },

    // Clear selection
    clear() {
      selectedElements.clear();
      selectedBounds = null;
      const overlay = svgElement.querySelector('.spatial-selection-overlay');
      if (overlay) overlay.innerHTML = '';

      // Notify export dialog
      if (exportDialog) {
        exportDialog.clearAreaSelection();
        document.dispatchEvent(new CustomEvent('areaSelectionCleared'));
      }

      notifyChange();
    },

    // Check if element is selected
    isSelected(element) {
      return selectedElements.has(element);
    },

    // Add element to selection
    addElement(element) {
      selectedElements.add(element);
      updateVisualization();
      notifyChange();
    },

    // Remove element from selection
    removeElement(element) {
      selectedElements.delete(element);
      updateVisualization();
      notifyChange();
    },
  };
}

/**
 * Filter SVG elements by spatial bounds.
 * Returns a new SVG with only elements intersecting the bounds.
 *
 * @param {SVGElement} svgDoc - Parsed SVG document
 * @param {Object} bounds - { x, y, width, height }
 * @returns {SVGElement} Filtered SVG document
 */
export function filterSvgByBounds(svgDoc, bounds) {
  const cloned = svgDoc.cloneNode(true);
  const toRemove = [];

  cloned.querySelectorAll('[data-kind]').forEach((el) => {
    try {
      const bbox = el.getBBox?.();
      if (!bbox) return;

      // Check intersection
      const intersects = !(
        bbox.x + bbox.width < bounds.x ||
        bbox.x > bounds.x + bounds.width ||
        bbox.y + bbox.height < bounds.y ||
        bbox.y > bounds.y + bounds.height
      );

      if (!intersects) {
        toRemove.push(el);
      }
    } catch {
      // Skip elements without bbox
    }
  });

  toRemove.forEach((el) => el.remove());
  return cloned;
}
