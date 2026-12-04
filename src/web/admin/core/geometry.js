/**
 * Geometry utilities for path operations.
 */

/**
 * Extract points from an SVG path element's d attribute.
 * Handles M (move) and L (line) commands, ignoring other command types.
 * @param {Element} pathElement
 * @returns {{ x: number, y: number }[]}
 */
export function getPathPoints(pathElement) {
  const d = pathElement.getAttribute('d');
  if (!d) return [];

  const points = [];
  // Match M and L commands followed by coordinates
  // Pattern: [ML] followed by optional whitespace and coordinate pairs
  const regex = /[ML]([\d\s,.-]+)/g;
  let match;

  while ((match = regex.exec(d))) {
    const coords = match[1].trim().split(/[\s,]+/).map(Number);
    // Process coordinate pairs
    for (let i = 0; i < coords.length; i += 2) {
      if (!isNaN(coords[i]) && !isNaN(coords[i + 1])) {
        points.push({ x: coords[i], y: coords[i + 1] });
      }
    }
  }

  return points;
}
