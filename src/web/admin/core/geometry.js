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
    const coords = match[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    // Process coordinate pairs
    for (let i = 0; i < coords.length; i += 2) {
      if (!isNaN(coords[i]) && !isNaN(coords[i + 1])) {
        points.push({ x: coords[i], y: coords[i + 1] });
      }
    }
  }

  return points;
}

/**
 * Generate SVG path data with quadratic Bezier curves using control handles.
 * @param {Array<{x: number, y: number}>} points - Main path points
 * @param {Array<{x: number, y: number}>} handles - Control points for curves
 * @returns {string} SVG path d attribute
 */
export function formatBezierPath(points, handles) {
  if (points.length < 2) throw new Error('Road needs at least 2 points');
  if (handles.length !== points.length - 1) {
    throw new Error('Must have one control handle per segment');
  }

  let pathData = `M${formatCoord(points[0])}`;

  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    const endPoint = points[i + 1];
    pathData += `Q${formatCoord(handle)}${formatCoord(endPoint)}`;
  }

  return pathData;
}

/**
 * Format a point as SVG coordinates.
 * @param {{x: number, y: number}} point
 * @returns {string}
 */
function formatCoord(point) {
  const x = Math.round(point.x * 100) / 100;
  const y = Math.round(point.y * 100) / 100;
  return `${x},${y}`;
}
