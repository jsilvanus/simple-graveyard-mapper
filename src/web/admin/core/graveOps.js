/**
 * Grave polygon operations: calculate, edit, and render grave polygons.
 * Graves are rectangles along row midlines, with width as the main editable parameter.
 * Entry and headstone sides are derived from row geometry.
 */

/**
 * Calculate a single grave polygon.
 * @param {Object} row - Row object with midline, entryLine, headstoneLineSegments
 * @param {number} placeIndex - 0-based place index (0 = place 1a, 1 = place 1b, 2 = place 2a, etc.)
 * @param {number} graveWidth - Width of grave perpendicular to midline (meters)
 * @returns {{x: number, y: number}[]} Array of 4 points [entry-left, entry-right, headstone-right, headstone-left]
 */
export function calculateGravePolygon(row, placeIndex, graveWidth) {
  if (!row.midline || row.midline.length < 2) return null;
  if (graveWidth <= 0) return null;

  // Row metadata - kept for future entry/headstone detection
  // const entryLine = row['data-entry-line'] || false;
  // const headstoneLineData = row['data-headstone-line-segment'];

  // Find this grave's position along the midline
  const gravePosition = calculateGravePositionAlongRow(
    row.midline,
    row.graveCount,
    placeIndex,
    row.graveLengths,
  );

  if (!gravePosition) return null;

  // Point on midline at grave center (along row)
  const centerPoint = gravePosition.centerPoint;
  const alongRowIndex = gravePosition.index;

  // Direction along row (from point to next point)
  let alongRowDir = { x: 0, y: 0 };
  if (alongRowIndex < row.midline.length - 1) {
    const p1 = row.midline[alongRowIndex];
    const p2 = row.midline[alongRowIndex + 1];
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (len > 0) {
      alongRowDir = { x: (p2.x - p1.x) / len, y: (p2.y - p1.y) / len };
    }
  }

  // Perpendicular direction (90° rotated, pointing "left" of row direction)
  // const perpDir = { x: -alongRowDir.y, y: alongRowDir.x };

  // Calculate grave extent perpendicular to row
  // const halfWidth = graveWidth / 2;

  // Which line? (entry or headstone)
  // Graves alternate: 1a and 1b (place 1 slot a and b), 2a and 2b, etc.
  // const isEntryLineSide = entryLine;
  // const isHeadstoneLineSide = headstoneLineData ? true : false;

  // Get entry and headstone line segments for this grave
  const entrySegment = getGraveEntryLine(row, placeIndex, centerPoint, alongRowDir);
  const headstoneSegment = getGraveHeadstoneLine(row, placeIndex, centerPoint, alongRowDir);

  if (!entrySegment || !headstoneSegment) return null;

  // Grave polygon: rectangle with entry and headstone at sides
  const entryLeft = entrySegment.p1;
  const entryRight = entrySegment.p2;
  const headstonRight = headstoneSegment.p2;
  const headstonLeft = headstoneSegment.p1;

  return [entryLeft, entryRight, headstonRight, headstonLeft];
}

/**
 * Find position of grave along row's midline.
 * @param {Object[]} midline - Array of {x, y} points
 * @param {number} graveCount - Total graves in row
 * @param {number} placeIndex - 0-based index
 * @param {number[]} graveLengths - Optional array of individual grave lengths
 * @returns {Object | null} {centerPoint: {x, y}, index: segmentIndex}
 */
function calculateGravePositionAlongRow(midline, graveCount, placeIndex, graveLengths) {
  if (!midline || midline.length < 2) return null;
  if (placeIndex < 0 || placeIndex >= graveCount) return null;

  // Calculate total row length
  let totalLength = 0;
  const segmentLengths = [];
  for (let i = 0; i < midline.length - 1; i++) {
    const p1 = midline[i];
    const p2 = midline[i + 1];
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    segmentLengths.push(len);
    totalLength += len;
  }

  if (totalLength === 0) return null;

  // Distance along row for this grave
  let graveLength;
  if (graveLengths && graveLengths[placeIndex]) {
    graveLength = graveLengths[placeIndex];
  } else {
    graveLength = totalLength / graveCount;
  }

  // Starting position of this grave
  let distanceFromStart = 0;
  for (let i = 0; i < placeIndex; i++) {
    if (graveLengths && graveLengths[i]) {
      distanceFromStart += graveLengths[i];
    } else {
      distanceFromStart += totalLength / graveCount;
    }
  }

  // Find center point along midline
  const centerDistance = distanceFromStart + graveLength / 2;
  let currentDist = 0;
  for (let i = 0; i < segmentLengths.length; i++) {
    if (currentDist + segmentLengths[i] >= centerDistance) {
      const p1 = midline[i];
      const p2 = midline[i + 1];
      const t = segmentLengths[i] > 0 ? (centerDistance - currentDist) / segmentLengths[i] : 0;
      const centerPoint = {
        x: p1.x + t * (p2.x - p1.x),
        y: p1.y + t * (p2.y - p1.y),
      };
      return { centerPoint, index: i };
    }
    currentDist += segmentLengths[i];
  }

  return null;
}

/**
 * Get entry line segment for a grave.
 * @param {Object} row
 * @param {number} placeIndex
 * @param {Object} centerPoint - Center of grave along midline
 * @param {Object} alongRowDir - Direction along row
 * @returns {Object | null} {p1: {x, y}, p2: {x, y}}
 */
function getGraveEntryLine(row, placeIndex, centerPoint, alongRowDir) {
  const entryLine = row['data-entry-line'];
  if (!entryLine) return null;

  // Perpendicular to row direction
  const perpDir = { x: -alongRowDir.y, y: alongRowDir.x };

  // For now: simple width calculation (can be enhanced with actual row entry geometry)
  const halfWidth = 1.0; // 2m wide by default (overridden by graveWidth parameter)

  return {
    p1: { x: centerPoint.x + perpDir.x * halfWidth, y: centerPoint.y + perpDir.y * halfWidth },
    p2: { x: centerPoint.x - perpDir.x * halfWidth, y: centerPoint.y - perpDir.y * halfWidth },
  };
}

/**
 * Get headstone line segment for a grave.
 * @param {Object} row
 * @param {number} placeIndex
 * @param {Object} centerPoint - Center of grave along midline
 * @param {Object} alongRowDir - Direction along row
 * @returns {Object | null} {p1: {x, y}, p2: {x, y}}
 */
function getGraveHeadstoneLine(row, placeIndex, centerPoint, alongRowDir) {
  const headstonLineData = row['data-headstone-line-segment'];
  if (!headstonLineData) return null;

  // Perpendicular to row direction
  const perpDir = { x: -alongRowDir.y, y: alongRowDir.x };

  // For now: simple width calculation
  const halfWidth = 1.0; // 2m wide by default

  return {
    p1: { x: centerPoint.x + perpDir.x * halfWidth, y: centerPoint.y + perpDir.y * halfWidth },
    p2: { x: centerPoint.x - perpDir.x * halfWidth, y: centerPoint.y - perpDir.y * halfWidth },
  };
}

/**
 * Generate grave polygons for an entire row.
 * @param {Object} row - Row object
 * @param {number} graveCount - Number of graves (overrides row.graveCount if provided)
 * @param {number} defaultWidth - Default width if graveLengths not set
 * @returns {Object[]} Array of {place, placeIndex, width, points}
 */
export function generateGravesForRow(row, graveCount, defaultWidth = 2.1) {
  if (!row || !row.midline) return [];

  const count = graveCount || row['data-grave-count'] || 20;
  const graves = [];

  for (let i = 0; i < count; i++) {
    const points = calculateGravePolygon(row, i, defaultWidth);
    if (points) {
      graves.push({
        place: formatPlace(i),
        placeIndex: i,
        width: defaultWidth,
        points,
        rowId: row['data-id'],
        rowSection: row['data-section'],
        rowLine: row['data-line'],
      });
    }
  }

  return graves;
}

/**
 * Format place number from 0-based index (0 → "1a", 1 → "1b", 2 → "2a", etc.).
 * @param {number} index
 * @returns {string}
 */
function formatPlace(index) {
  const slotSize = 2; // a and b slots
  const placeNum = Math.floor(index / slotSize) + 1;
  const slot = index % slotSize === 0 ? 'a' : 'b';
  return `${placeNum}${slot}`;
}

/**
 * Update grave width and recalculate polygon.
 * @param {Object} grave - Grave object (mutated)
 * @param {number} newWidth
 * @param {Object} row - Row object (for recalculation)
 */
export function updateGraveWidth(grave, newWidth, row) {
  if (newWidth <= 0 || newWidth > 5) return false; // Validation
  grave.width = newWidth;
  const points = calculateGravePolygon(row, grave.placeIndex, newWidth);
  if (points) {
    grave.points = points;
    return true;
  }
  return false;
}

/**
 * Update multiple grave widths at once.
 * @param {Object} row - Row object
 * @param {number[]} widths - Array of widths per place
 * @returns {Object[]} Updated graves
 */
export function updateGraveWidths(row, widths) {
  const graves = [];
  const count = row['data-grave-count'] || widths.length;

  for (let i = 0; i < count; i++) {
    const width = widths[i] || (count > 0 ? row['data-grave-widths'] : 2.1);
    const points = calculateGravePolygon(row, i, width);
    if (points) {
      graves.push({
        place: formatPlace(i),
        placeIndex: i,
        width,
        points,
        rowId: row['data-id'],
      });
    }
  }

  return graves;
}

/**
 * Save grave widths to row element.
 * @param {SVGElement} rowElement
 * @param {Object[]} graves
 */
export function saveGraveWidthsToRow(rowElement, graves) {
  const widths = graves.map((g) => g.width.toFixed(2));
  rowElement.setAttribute('data-grave-widths', widths.join(','));
}

/**
 * Load grave widths from row element.
 * @param {SVGElement} rowElement
 * @returns {number[]}
 */
export function loadGraveWidthsFromRow(rowElement) {
  const widthsStr = rowElement.getAttribute('data-grave-widths');
  if (!widthsStr) return [];
  return widthsStr.split(',').map((w) => parseFloat(w));
}
