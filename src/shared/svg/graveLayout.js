/**
 * Graves are derived polygons inside a row. They are not independent map
 * elements: changing the row changes all of its graves.
 */

import { parsePoints } from './geometry.js';
import { fourSides, resolveRowEnds, rowAxis, sideMidpoint } from './rowEnds.js';
import { placeFromOf, placeRange } from './placeRange.js';

const DEFAULT_GRAVE_WIDTH = 2.1;

/**
 * Removes repeated and closing points. Returns the cleaned points and, for each
 * input point, the index of the cleaned point it became (a dropped closing
 * point maps to 0), so stored edge indices can follow the same clean-up.
 */
export function cleanPointsWithMap(points) {
  const result = [];
  const map = [];
  const eps = Number.EPSILON * 100;
  for (const point of points ?? []) {
    const x = Number(point?.x);
    const y = Number(point?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      map.push(-1);
      continue;
    }
    const previous = result[result.length - 1];
    if (previous && Math.hypot(x - previous.x, y - previous.y) <= eps) {
      map.push(result.length - 1);
      continue;
    }
    result.push({ x, y });
    map.push(result.length - 1);
  }
  if (
    result.length > 1 &&
    Math.hypot(result[0].x - result.at(-1).x, result[0].y - result.at(-1).y) <= eps
  ) {
    const dropped = result.length - 1;
    result.pop();
    for (let i = 0; i < map.length; i++) if (map[i] === dropped) map[i] = 0;
  }
  return { points: result, map };
}

export function normalisePolygonPoints(points) {
  return cleanPointsWithMap(points).points;
}

function rowPoints(row) {
  const points = Array.isArray(row?.points)
    ? row.points
    : parsePoints(row?.getAttribute?.('points'));
  return points
    .map((point) => ({ x: Number(point?.x), y: Number(point?.y) }))
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
}

/** Index rows (from `index()`) keep these under their own keys. */
const INDEX_ROW_KEYS = { 'data-start': 'start', 'data-end': 'end', 'data-grave-count': 'count' };

function rowAttribute(row, name) {
  return row?.getAttribute?.(name) ?? row?.[name] ?? row?.[INDEX_ROW_KEYS[name]] ?? null;
}

function rowGraveCount(row, fallback = 1) {
  const stored = rowAttribute(row, 'data-grave-count') ?? row?.graveCount;
  return Math.max(1, Math.floor(Number(stored) || fallback));
}

function edgeIndex(row, name) {
  const value = rowAttribute(row, name);
  if (value === null || value === '') return null;
  const index = Number(value);
  return Number.isInteger(index) ? index : null;
}

function edgeVector(points, index) {
  const from = points[index];
  const to = points[(index + 1) % points.length];
  return { x: to.x - from.x, y: to.y - from.y };
}

function cross(first, second) {
  return first.x * second.y - first.y * second.x;
}

function edgeLength(points, index) {
  const vector = edgeVector(points, index);
  return Math.hypot(vector.x, vector.y);
}

/** Return null for a supported convex quadrilateral, otherwise a validation reason. */
export function quadrilateralValidationError(points) {
  if (points.length !== 4) return 'A row quadrilateral needs exactly four vertices.';
  const lengths = points.map((_, index) => edgeLength(points, index));
  const scale = Math.max(...lengths);
  if (!(scale > 0) || lengths.some((length) => length <= scale * Number.EPSILON * 16)) {
    return 'A row quadrilateral has a zero-length edge.';
  }

  let orientation = 0;
  for (let index = 0; index < points.length; index++) {
    const previous = edgeVector(points, (index + points.length - 1) % points.length);
    const current = edgeVector(points, index);
    const turn = cross(previous, current);
    const angularTolerance =
      Math.hypot(previous.x, previous.y) * Math.hypot(current.x, current.y) * 1e-12;
    if (Math.abs(turn) <= angularTolerance) return 'A row quadrilateral has a collinear vertex.';
    const sign = Math.sign(turn);
    if (orientation && sign !== orientation) return 'A row quadrilateral must be convex.';
    orientation = sign;
  }
  return null;
}

/**
 * The row's start and end edges (see `rowEnds.js`). A stored pair that is
 * usable always wins; otherwise the ends come from the shape. Kept as a thin
 * wrapper for callers that need the ends of a single row.
 */
export function identifyTransverseEdges(row, points) {
  if (quadrilateralValidationError(points)) return null;
  return resolveRowEnds(points, edgeIndex(row, 'data-start'), edgeIndex(row, 'data-end'));
}

function interpolate(from, to, amount) {
  return {
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
  };
}

function stripLayout(row, points, edges, widths, first) {
  const startA = points[edges.start];
  const startB = points[(edges.start + 1) % points.length];
  const endA = points[edges.end];
  const endB = points[(edges.end + 1) % points.length];
  const endForStartA = endB;
  const endForStartB = endA;
  const total = widths.reduce((sum, width) => sum + width, 0);
  let cumulative = 0;
  const startMidpoint = interpolate(startA, startB, 0.5);
  const endMidpoint = interpolate(endA, endB, 0.5);
  const axisX = endMidpoint.x - startMidpoint.x;
  const axisY = endMidpoint.y - startMidpoint.y;
  const axisLength = Math.hypot(axisX, axisY);
  const axis = { x: axisX / axisLength, y: axisY / axisLength };
  const project = (point) => point.x * axis.x + point.y * axis.y;

  const graves = widths.map((width, index) => {
    const lo = cumulative / total;
    cumulative += width;
    const hi = cumulative / total;
    return {
      place: formatPlaceFrom(index, first),
      placeIndex: index,
      width,
      points:
        widths.length === 1
          ? points.map((point) => ({ ...point }))
          : [
              interpolate(startA, endForStartA, lo),
              interpolate(startB, endForStartB, lo),
              interpolate(startB, endForStartB, hi),
              interpolate(startA, endForStartA, hi),
            ],
      rowId: row?.getAttribute?.('id') ?? row?.['data-id'] ?? null,
      rowSection: row?.getAttribute?.('data-section') ?? row?.['data-section'] ?? null,
      rowLine: row?.getAttribute?.('data-line') ?? row?.['data-line'] ?? null,
    };
  });
  return {
    graves,
    axis,
    min: project(startMidpoint),
    max: project(endMidpoint),
    widths,
  };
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
    Math.hypot(result[0].x - result.at(-1).x, result[0].y - result.at(-1).y) <= Number.EPSILON * 100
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
  const sourcePoints = rowPoints(row);
  const cleaned = cleanPointsWithMap(sourcePoints);
  const points = cleaned.points;
  const count = Math.max(1, Math.floor(Number(graveCount) || 1));
  const first = placeFromOf(row);
  if (points.length < 3) return { graves: [], axis: { x: 1, y: 0 }, min: 0, max: 0 };
  const quadrilateralError = points.length === 4 ? quadrilateralValidationError(points) : null;
  if (quadrilateralError) {
    return {
      graves: [],
      axis: { x: 1, y: 0 },
      min: 0,
      max: 0,
      widths: normaliseWidths(widths, count),
      validationError: quadrilateralError,
    };
  }

  const mapEdge = (index) =>
    Number.isInteger(index) && index >= 0 && index < cleaned.map.length && cleaned.map[index] >= 0
      ? cleaned.map[index]
      : index;
  const ends = resolveRowEnds(
    points,
    mapEdge(edgeIndex(row, 'data-start')),
    mapEdge(edgeIndex(row, 'data-end')),
  );
  const resolvedWidths = normaliseWidths(widths, count);
  const sides = fourSides(points);
  // Strips need the four corners to form a valid quadrilateral. A concave row with
  // extra points fails that test and is sliced by the clipping branch below.
  const corners = sides ? sides.corners.map((index) => points[index]) : null;
  if (sides && !quadrilateralValidationError(corners)) {
    // Four sides (with or without extra points): strips between the two ends.
    const quad = corners;
    const edges = { start: sides.side[ends.start], end: sides.side[ends.end] };
    return stripLayout(row, quad, edges, resolvedWidths, first);
  }

  // More than four sides: slice across the axis from the start edge to the end edge.
  const startMid = sideMidpoint(points, ends.start);
  const endMid = sideMidpoint(points, ends.end);
  let axis = { x: endMid.x - startMid.x, y: endMid.y - startMid.y };
  const axisLength = Math.hypot(axis.x, axis.y);
  axis =
    axisLength > Number.EPSILON * 100
      ? { x: axis.x / axisLength, y: axis.y / axisLength }
      : rowAxis(points);
  const project = (point) => point.x * axis.x + point.y * axis.y;
  const projections = points.map(project);
  const min = Math.min(...projections);
  const max = Math.max(...projections);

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
        place: formatPlaceFrom(index, first),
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
  const count = rowGraveCount(row);
  const widths = loadGraveWidthsFromRow(row, count);
  if (!Number.isInteger(placeIndex) || placeIndex < 0 || placeIndex >= count) return null;
  widths[placeIndex] = graveWidth;
  return getGraveLayout(row, count, widths).graves[placeIndex]?.points ?? null;
}

/** Format a sequential place number (1, 2, 3, ...) from a 0-based index. */
export function formatPlace(index) {
  return String(index + 1);
}

/**
 * The place number of a grave in a row that starts numbering at `first`.
 * `index` is 0-based within the row, so `formatPlaceFrom(0, 7)` is '7'.
 * @param {number} index 0-based index of the grave in its row
 * @param {number} [first] the row's first place (1 when absent)
 * @returns {string}
 */
export function formatPlaceFrom(index, first = 1) {
  return String(first + index);
}

/**
 * The graves of a saved row, with the row's own count, widths and place numbers.
 * Returns [] when the row has no count (see `placeRange`).
 *
 * This is what publishing uses: each row numbers its graves from its own
 * `data-place-from`, so a second piece of a row does not restart at 1.
 *
 * @param {any} row a line element, or a line row from `index()`
 * @returns {object[]} graves as returned by `getGraveLayout`
 */
export function rowGraves(row) {
  const range = placeRange(row);
  if (!range) return [];
  const count = range.to - range.from + 1;
  const widths = loadGraveWidthsFromRow(row, count);
  return getGraveLayout(row, count, widths).graves;
}

export function updateGraveWidth(grave, newWidth, row) {
  if (newWidth <= 0 || newWidth > 5) return false;
  grave.width = newWidth;
  const count = rowGraveCount(row);
  const points = calculateGravePolygon(row, grave.placeIndex, newWidth);
  if (!points || count < 1) return false;
  grave.points = points;
  return true;
}

export function updateGraveWidths(row, widths) {
  const count = rowGraveCount(row, widths.length);
  return getGraveLayout(row, count, widths).graves;
}

export function saveGraveWidthsToRow(rowElement, graves) {
  rowElement.setAttribute(
    'data-grave-widths',
    graves.map((grave) => grave.width.toFixed(2)).join(','),
  );
}

export function loadGraveWidthsFromRow(rowElement, expectedCount = 0) {
  const values = String(rowAttribute(rowElement, 'data-grave-widths') ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
  // Widths written before this unit change were shares that sum to about 1: scale
  // them so that the mean is DEFAULT_GRAVE_WIDTH. Only the ratios matter to the layout.
  const sum = values.reduce((total, value) => total + value, 0);
  if (values.length >= 2 && sum <= 1.01) {
    for (let i = 0; i < values.length; i++)
      values[i] = values[i] * DEFAULT_GRAVE_WIDTH * values.length;
  }
  if (expectedCount <= values.length) return values;
  return [
    ...values,
    ...Array.from({ length: expectedCount - values.length }, () => DEFAULT_GRAVE_WIDTH),
  ];
}

/**
 * Moves the divider between grave `index` and `index + 1` to `target`, a position
 * measured along the row in the same units as the widths. Each grave keeps at
 * least the smaller of 0.15 and a quarter of the pair, so a pair of small widths
 * cannot be pushed negative. The sum of the pair is unchanged.
 */
export function moveGraveDivider(widths, index, target) {
  const before = widths.slice(0, index).reduce((sum, width) => sum + width, 0);
  const pair = widths[index] + widths[index + 1];
  const minimum = Math.min(0.15, pair / 4);
  const cumulative = Math.max(before + minimum, Math.min(before + pair - minimum, target));
  const next = [...widths];
  next[index] = cumulative - before;
  next[index + 1] = pair - next[index];
  return next;
}
