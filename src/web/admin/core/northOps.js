/**
 * North calibration: determine map orientation based on a compass bearing.
 *
 * The SVG root stores <svg data-north-bearing="45" ...> to indicate that
 * a reference line points in direction 45° (NE). This can be used to rotate
 * the map so north faces up.
 */

/**
 * Extract north bearing from SVG root element.
 * @param {Element} svgRoot
 * @returns {number} Bearing in degrees (0-360), where 0=North. Default 0.
 */
export function getNorthBearing(svgRoot) {
  if (!svgRoot) return 0;
  const bearing = svgRoot.getAttribute('data-north-bearing');
  return bearing ? parseFloat(bearing) : 0;
}

/**
 * Set north bearing on SVG root element.
 * @param {Element} svgRoot
 * @param {number} bearing Bearing in degrees (0-360)
 */
export function setNorthBearing(svgRoot, bearing) {
  if (!svgRoot || !Number.isFinite(bearing)) {
    if (svgRoot) svgRoot.setAttribute('data-north-bearing', '0');
    return;
  }
  // Normalize to 0-360 range
  bearing = ((bearing % 360) + 360) % 360;
  // Store without trailing .0
  const str = bearing.toFixed(1).replace(/\.0$/, '');
  svgRoot.setAttribute('data-north-bearing', str);
}

/**
 * Reset north to default (0 = North is up).
 * @param {Element} svgRoot
 */
export function resetNorth(svgRoot) {
  if (svgRoot) svgRoot.setAttribute('data-north-bearing', '0');
}

/**
 * Calculate the angle of a line in degrees.
 * @param {{x: number, y: number}} p1 Start point
 * @param {{x: number, y: number}} p2 End point
 * @returns {number} Angle in degrees (0-360), where 0=East, 90=South
 */
export function calculateLineAngle(p1, p2) {
  const radians = Math.atan2(p2.y - p1.y, p2.x - p1.x);
  let degrees = (radians * 180) / Math.PI;
  // Normalize to 0-360
  return ((degrees % 360) + 360) % 360;
}

/**
 * Get the rotation needed to align a vector with a bearing.
 * @param {number} lineAngle The angle of the drawn line (0-360)
 * @param {number} bearing The compass bearing it should represent (0-360)
 * @returns {number} Rotation angle needed (0-360)
 */
export function calculateRotation(lineAngle, bearing) {
  const rotation = bearing - lineAngle;
  return ((rotation % 360) + 360) % 360;
}

/**
 * Convert compass bearing to SVG rotation.
 * SVG rotates counter-clockwise; compass bearings go clockwise.
 * @param {number} bearing Compass bearing (0=North)
 * @returns {number} SVG rotation angle
 */
export function bearingToRotation(bearing) {
  return -bearing;
}

/**
 * Get cardinal direction name for a bearing.
 * @param {number} bearing Compass bearing (0-360)
 * @returns {string} Cardinal name ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
 */
export function getCardinal(bearing) {
  // Normalize to 0-360
  bearing = ((bearing % 360) + 360) % 360;
  const index = Math.round(bearing / 45) % 8;
  const cardinals = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return cardinals[index];
}

/**
 * Format bearing for display.
 * @param {number} bearing Compass bearing (0-360)
 * @returns {string} Formatted string (e.g., "45.0° (NE)")
 */
export function formatBearing(bearing) {
  bearing = ((bearing % 360) + 360) % 360;
  const cardinal = getCardinal(bearing);
  return `${bearing.toFixed(1)}° (${cardinal})`;
}

/**
 * Validate a bearing value.
 * @param {number} bearing
 * @returns {boolean}
 */
export function isValidBearing(bearing) {
  return Number.isFinite(bearing) && bearing >= 0 && bearing <= 360;
}

/**
 * Snap bearing to nearest 5-degree increment for easier interaction.
 * @param {number} bearing
 * @returns {number} Snapped bearing
 */
export function snapBearing(bearing) {
  return Math.round(bearing / 5) * 5;
}
