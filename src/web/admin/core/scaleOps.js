/**
 * Scale calibration: convert between vector units and real-world meters.
 *
 * The SVG root stores <svg data-meters-per-unit="0.5" ...> to map vector coordinates
 * to real-world distances. For example, 0.5 means 1 vector unit = 0.5 real-world meters.
 */

/**
 * Extract scale factor from SVG root element.
 * @param {Element} svgRoot
 * @returns {number | null} Meters per vector unit, or null if not set
 */
export function getMetersPerUnit(svgRoot) {
  if (!svgRoot) return null;
  const scale = svgRoot.getAttribute('data-meters-per-unit');
  return scale ? parseFloat(scale) : null;
}

/**
 * Set scale factor on SVG root element.
 * @param {Element} svgRoot
 * @param {number} metersPerUnit Meters per vector unit (e.g., 0.5)
 */
export function setMetersPerUnit(svgRoot, metersPerUnit) {
  if (!svgRoot || !Number.isFinite(metersPerUnit) || metersPerUnit <= 0) {
    if (svgRoot) svgRoot.removeAttribute('data-meters-per-unit');
    return;
  }
  svgRoot.setAttribute(
    'data-meters-per-unit',
    metersPerUnit.toFixed(10).replace(/0+$/, '').replace(/\.$/, ''),
  );
}

/**
 * Remove scale from SVG root (reset to no calibration).
 * @param {Element} svgRoot
 */
export function resetScale(svgRoot) {
  if (svgRoot) svgRoot.removeAttribute('data-meters-per-unit');
}

/**
 * Convert vector distance to real-world meters.
 * @param {number} vectorDistance Distance in vector units
 * @param {number | null} metersPerUnit Scale factor (from getMetersPerUnit)
 * @returns {number | null} Distance in meters, or null if scale not set
 */
export function vectorToMeters(vectorDistance, metersPerUnit) {
  if (!Number.isFinite(vectorDistance) || !metersPerUnit) return null;
  return vectorDistance * metersPerUnit;
}

/**
 * Convert real-world meters to vector distance.
 * @param {number} metersDistance Distance in real-world meters
 * @param {number | null} metersPerUnit Scale factor
 * @returns {number | null} Distance in vector units, or null if scale not set
 */
export function metersToVector(metersDistance, metersPerUnit) {
  if (!Number.isFinite(metersDistance) || !metersPerUnit) return null;
  return metersDistance / metersPerUnit;
}

/**
 * Calculate scale factor from a reference line.
 * @param {number} vectorLength Length of drawn line in vector units
 * @param {number} realWorldLength Measured real-world length in meters
 * @returns {number} Meters per vector unit (e.g., 0.5)
 * @throws {Error} If inputs are invalid
 */
export function calculateScale(vectorLength, realWorldLength) {
  if (!Number.isFinite(vectorLength) || vectorLength <= 0) {
    throw new Error('Vector length must be positive');
  }
  if (!Number.isFinite(realWorldLength) || realWorldLength <= 0) {
    throw new Error('Real-world length must be positive');
  }
  return realWorldLength / vectorLength;
}

/**
 * Format a distance for display.
 * @param {number} vectorDistance Distance in vector units
 * @param {number | null} metersPerUnit Scale factor (or null for no scale)
 * @returns {string} Formatted distance (e.g., "50.00 m" or "100.00 units")
 */
export function formatDistance(vectorDistance, metersPerUnit) {
  if (!Number.isFinite(vectorDistance)) return '';

  if (!metersPerUnit) {
    return `${vectorDistance.toFixed(2)} units`;
  }

  const meters = vectorToMeters(vectorDistance, metersPerUnit);
  return `${meters.toFixed(2)} m`;
}

/**
 * Format a distance with both meters and units.
 * @param {number} vectorDistance Distance in vector units
 * @param {number | null} metersPerUnit Scale factor
 * @returns {string} Formatted distance (e.g., "50.00 m (100.00 units)")
 */
export function formatDistanceFull(vectorDistance, metersPerUnit) {
  if (!Number.isFinite(vectorDistance)) return '';

  if (!metersPerUnit) {
    return `${vectorDistance.toFixed(2)} units`;
  }

  const meters = vectorToMeters(vectorDistance, metersPerUnit);
  return `${meters.toFixed(2)} m (${vectorDistance.toFixed(2)} units)`;
}

/**
 * Format area (square units to square meters).
 * @param {number} squareUnits Area in square vector units
 * @param {number | null} metersPerUnit Scale factor
 * @returns {string} Formatted area (e.g., "50.00 m²" or "100.00 units²")
 */
export function formatArea(squareUnits, metersPerUnit) {
  if (!Number.isFinite(squareUnits)) return '';

  if (!metersPerUnit) {
    return `${squareUnits.toFixed(2)} units²`;
  }

  const squareMeters = squareUnits * metersPerUnit * metersPerUnit;
  return `${squareMeters.toFixed(2)} m²`;
}

/**
 * Format area with both square meters and square units.
 * @param {number} squareUnits Area in square vector units
 * @param {number | null} metersPerUnit Scale factor
 * @returns {string} Formatted area (e.g., "50.00 m² (100.00 units²)")
 */
export function formatAreaFull(squareUnits, metersPerUnit) {
  if (!Number.isFinite(squareUnits)) return '';

  if (!metersPerUnit) {
    return `${squareUnits.toFixed(2)} units²`;
  }

  const squareMeters = squareUnits * metersPerUnit * metersPerUnit;
  return `${squareMeters.toFixed(2)} m² (${squareUnits.toFixed(2)} units²)`;
}
