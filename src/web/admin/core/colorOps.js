/**
 * Color management for sections, lines, and notes. Provides commands for
 * setting and managing colors on drawable elements. Colors are stored as
 * data-color attributes and are used for visual differentiation in the editor.
 */

/**
 * Create a command to set a color on an element (section, line, or note).
 * @param {any} doc the SVG document
 * @param {string} elementId the element ID
 * @param {string | null} color the hex color (or null to remove)
 * @returns {{ label: string, do: (doc: any) => void, undo: (doc: any) => void }}
 */
export function setColorCommand(doc, elementId, color) {
  return {
    label: color ? 'Set color' : 'Remove color',
    do(doc) {
      const el = doc.getElementById(elementId);
      if (!el) return;
      if (color) {
        el.setAttribute('data-color', color);
      } else {
        el.removeAttribute('data-color');
      }
    },
    undo(doc) {
      const el = doc.getElementById(elementId);
      if (!el) return;
      const prevColor = el.getAttribute('data-color');
      if (prevColor) {
        el.setAttribute('data-color', prevColor);
      } else {
        el.removeAttribute('data-color');
      }
    },
  };
}

/**
 * Get the color of an element, or a default if not set.
 * @param {Element} element
 * @param {string} [defaultColor]
 * @returns {string | null}
 */
export function getElementColor(element, defaultColor) {
  return element?.getAttribute('data-color') ?? defaultColor ?? null;
}

/**
 * Predefined color palette for easy access.
 */
export const COLOR_PALETTE = [
  '#FF6B6B',
  '#4ECDC4',
  '#45B7D1',
  '#FFA07A',
  '#98D8C8',
  '#F7DC6F',
  '#BB8FCE',
  '#85C1E2',
  '#F8B88B',
  '#ABEBC6',
  '#D7DBDD',
  '#52829F',
];
