/**
 * Graves are derived polygons inside a row. They are not independent map
 * elements: changing the row changes all of its graves.
 */

const DEFAULT_GRAVE_WIDTH = 2.1;

function rowPoints(row) {
  if (Array.isArray(row?.points)) return row.points.map((p) => ({ x: Number(p.x), y: Number(p.y) }));
  if (!row?.getAttribute) return [];
  return String(row.getAttribute('points') ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((pair) => {
      const [x, y] = pair.split(',').map(Number);
      return { x, y };
    });
}

function principalAxis(points) {
  const origin = {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const point of points) {
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

function clipHalfPlane(points, keep) {
  const result = [];
  for (let i = 0; i < points.length; i++) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    const currentValue = keep(current);
    const nextValue = keep(next);
    const currentInside = currentValue >= 0;
    const nextInside = nextValue >= 0;
    if (currentInside) result.push(current);
    if (currentInside !== nextInside) {
      const t = currentValue / (currentValue - nextValue);
      result.push({
        x: current.x + (next.x - current.x) * t,
        y: current.y + (next.y - current.y) * t,
      });
    }
  }
  return dedupe(result);
}

function dedupe(points) {
  const result = [];
  for (const point of points) {
    const previous = result[result.length - 1];
    if (
      !previous ||
      Math.hypot(point.x - previous.x, point.y - previous.y) > Number.EPSILON * 100
    ) {
      result.push(point);
    }
  }
  if (
    result.length > 1 &&
    Math.hypot(result[0].x - result.at(-1).x, result[0].y - result.at(-1).y) <=
      Number.EPSILON * 100
  ) {
    result.pop();
  }
  return result;
}

function normaliseWidths(widths, count) {
  const values = Array.from({ length: count }, (_, index) => {
    const value = Number(widths?.[index]);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_GRAVE_WIDTH;
  });
  return values;
}

/**
 * Return the complete derived geometry for a row.
 * @param {any} row
 * @param {number} graveCount
 * @param {number[]} [widths]
 */
export function getGraveLayout(row, graveCount, widths = []) {
  const points = rowPoints(row);
  const count = Math.max(1, Math.floor(Number(graveCount) || 1));
  if (points.length < 3) return { graves: [], axis: { x: 1, y: 0 }, min: 0, max: 0 };

  const axis = principalAxis(points);
  const project = (point) => point.x * axis.x + point.y * axis.y;
  const projections = points.map(project);
  const min = Math.min(...projections);
  const max = Math.max(...projections);
  const resolvedWidths = normaliseWidths(widths, count);
  const totalWidth = resolvedWidths.reduce((sum, width) => sum + width, 0);
  let cumulative = 0;
  const graves = [];

  for (let index = 0; index < count; index++) {
    const lo = min + ((max - min) * cumulative) / totalWidth;
    cumulative += resolvedWidths[index];
    const hi = min + ((max - min) * cumulative) / totalWidth;
    let polygon = clipHalfPlane(points, (point) => project(point) - lo);
    polygon = clipHalfPlane(polygon, (point) => hi - project(point));
    if (polygon.length >= 3) {
      graves.push({
        place: formatPlace(index),
        placeIndex: index,
        width: resolvedWidths[index],
        points: polygon,
        rowId: row?.getAttribute?.('id') ?? row?.['data-id'] ?? null,
        rowSection: row?.getAttribute?.('data-section') ?? row?.['data-section'] ?? null,
        rowLine: row?.getAttribute?.('data-line') ?? row?.['data-line'] ?? null,
      });
    }
  }

  return { graves, axis, min, max, widths: resolvedWidths };
}

/**
 * Generate all grave polygons within a row.
 * @param {any} row
 * @param {number} graveCount
 * @param {number[] | number} [widths]
 */
export function generateGravesForRow(row, graveCount, widths = []) {
  return getGraveLayout(row, graveCount, Array.isArray(widths) ? widths : []).graves;
}

export function calculateGravePolygon(row, placeIndex, graveWidth) {
  const count = Math.max(1, Math.floor(Number(row?.graveCount ?? row?.['data-grave-count']) || 1));
  const widths = Array.from({ length: count }, () => graveWidth);
  return getGraveLayout(row, count, widths).graves[placeIndex]?.points ?? null;
}

/**
 * Format place number from 0-based index (0 -> "1a", 1 -> "1b", ...).
 */
export function formatPlace(index) {
  return `${Math.floor(index / 2) + 1}${index % 2 === 0 ? 'a' : 'b'}`;
}

export function updateGraveWidth(grave, newWidth, row) {
  if (newWidth <= 0 || newWidth > 5) return false;
  grave.width = newWidth;
  const count = Math.max(1, Math.floor(Number(row?.graveCount ?? row?.['data-grave-count']) || 1));
  const points = calculateGravePolygon(row, grave.placeIndex, newWidth);
  if (!points || count < 1) return false;
  grave.points = points;
  return true;
}

export function updateGraveWidths(row, widths) {
  const count = Math.max(1, Math.floor(Number(row?.graveCount ?? row?.['data-grave-count']) || widths.length));
  return getGraveLayout(row, count, widths).graves;
}

export function saveGraveWidthsToRow(rowElement, graves) {
  rowElement.setAttribute('data-grave-widths', graves.map((grave) => grave.width.toFixed(2)).join(','));
}

export function loadGraveWidthsFromRow(rowElement, expectedCount = 0) {
  const values = String(rowElement?.getAttribute?.('data-grave-widths') ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
  if (expectedCount <= values.length) return values;
  return [
    ...values,
    ...Array.from({ length: expectedCount - values.length }, () => DEFAULT_GRAVE_WIDTH),
  ];
}
