/**
 * Graves are derived polygons inside a row. They are not independent map
 * elements: changing the row changes all of its graves.
 */

import { parsePoints } from '../../../shared/svg/geometry.js';

const DEFAULT_GRAVE_WIDTH = 2.1;
export const PARALLEL_EDGE_ANGLE_TOLERANCE = (0.75 * Math.PI) / 180;

export function normalisePolygonPoints(points) {
  const result = [];
  for (const point of points ?? []) {
    const x = Number(point?.x);
    const y = Number(point?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const previous = result[result.length - 1];
    if (previous && Math.hypot(x - previous.x, y - previous.y) <= Number.EPSILON * 100) continue;
    result.push({ x, y });
  }
  if (
    result.length > 1 &&
    Math.hypot(result[0].x - result.at(-1).x, result[0].y - result.at(-1).y) <= Number.EPSILON * 100
  ) {
    result.pop();
  }
  return result;
}

function rowPoints(row) {
  const points = Array.isArray(row?.points)
    ? row.points
    : parsePoints(row?.getAttribute?.('points'));
  return points
    .map((point) => ({ x: Number(point?.x), y: Number(point?.y) }))
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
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

function numberingAxis(row, points, axis) {
  const startValue = row?.getAttribute?.('data-start') ?? row?.['data-start'];
  const endValue = row?.getAttribute?.('data-end') ?? row?.['data-end'];
  const start = startValue === null || startValue === '' ? -1 : Number(startValue);
  const end = endValue === null || endValue === '' ? -1 : Number(endValue);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < 0 ||
    start >= points.length ||
    end >= points.length ||
    start === end
  ) {
    return axis;
  }
  const startMid = {
    x: (points[start].x + points[(start + 1) % points.length].x) / 2,
    y: (points[start].y + points[(start + 1) % points.length].y) / 2,
  };
  const endMid = {
    x: (points[end].x + points[(end + 1) % points.length].x) / 2,
    y: (points[end].y + points[(end + 1) % points.length].y) / 2,
  };
  const dx = endMid.x - startMid.x;
  const dy = endMid.y - startMid.y;
  const length = Math.hypot(dx, dy);
  return Number.isFinite(length) && length > Number.EPSILON * 100
    ? { x: dx / length, y: dy / length }
    : axis;
}

function rowAttribute(row, name) {
  return row?.getAttribute?.(name) ?? row?.[name] ?? null;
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

function dot(first, second) {
  return first.x * second.x + first.y * second.y;
}

function edgeLength(points, index) {
  const vector = edgeVector(points, index);
  return Math.hypot(vector.x, vector.y);
}

function pairKey(first, second) {
  return Math.min(first, second) === 0 && Math.max(first, second) === 2 ? '02' : '13';
}

function isOppositePair(first, second) {
  return (
    Number.isInteger(first) &&
    Number.isInteger(second) &&
    first >= 0 &&
    second >= 0 &&
    first !== second &&
    first < 4 &&
    second < 4 &&
    Math.abs(first - second) === 2
  );
}

function parallelEdgePair(points, first, second, angleTolerance) {
  if (!isOppositePair(first, second)) return false;
  const firstVector = edgeVector(points, first);
  const secondVector = edgeVector(points, second);
  const firstLength = Math.hypot(firstVector.x, firstVector.y);
  const secondLength = Math.hypot(secondVector.x, secondVector.y);
  if (!(firstLength > 0) || !(secondLength > 0)) return false;
  const angleError = Math.abs(cross(firstVector, secondVector)) / (firstLength * secondLength);
  return dot(firstVector, secondVector) < 0 && angleError <= Math.sin(angleTolerance);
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
 * Identify the row's parallel transverse ends.
 *
 * Explicit numbering metadata wins. Entry/headstone metadata is accepted only
 * when it identifies the geometrically shorter or only parallel edge pair.
 * Otherwise the unique/shorter opposite pair is used. Ambiguous squares return
 * null so callers can retain their existing safe fallback.
 */
export function identifyTransverseEdges(row, points, options = {}) {
  const angleTolerance =
    Number(options.angleTolerance) > 0
      ? Number(options.angleTolerance)
      : PARALLEL_EDGE_ANGLE_TOLERANCE;
  if (quadrilateralValidationError(points)) return null;

  const pairs = [
    [0, 2],
    [1, 3],
  ];
  const parallelPairs = pairs.filter(([first, second]) =>
    parallelEdgePair(points, first, second, angleTolerance),
  );
  const metadataPair = (startName, endName) => {
    const start = edgeIndex(row, startName);
    const end = edgeIndex(row, endName);
    return parallelPairs.some(
      ([first, second]) =>
        (start === first && end === second) || (start === second && end === first),
    )
      ? { start, end }
      : null;
  };

  const numbered = metadataPair('data-start', 'data-end');
  if (numbered) return { ...numbered, source: 'numbering' };

  const marker = metadataPair('data-entry-edge', 'data-headstone-edge');
  if (marker) {
    const markerKey = pairKey(marker.start, marker.end);
    const markerLength = edgeLength(points, marker.start) + edgeLength(points, marker.end);
    const other = parallelPairs.find(([first, second]) => pairKey(first, second) !== markerKey);
    const otherLength = other
      ? edgeLength(points, other[0]) + edgeLength(points, other[1])
      : Infinity;
    const lengthTolerance = Math.max(1, markerLength, otherLength) * 1e-9;
    if (!other || markerLength <= otherLength + lengthTolerance) {
      return { ...marker, source: 'markers' };
    }
  }

  if (parallelPairs.length === 1) {
    const [start, end] = parallelPairs[0];
    return { start, end, source: 'geometry' };
  }
  if (parallelPairs.length !== 2) return null;

  const [first, second] = parallelPairs;
  const firstLength = edgeLength(points, first[0]) + edgeLength(points, first[1]);
  const secondLength = edgeLength(points, second[0]) + edgeLength(points, second[1]);
  const lengthTolerance = Math.max(1, firstLength, secondLength) * 1e-9;
  if (Math.abs(firstLength - secondLength) <= lengthTolerance) return null;
  const [start, end] = firstLength < secondLength ? first : second;
  return { start, end, source: 'geometry' };
}

function interpolate(from, to, amount) {
  return {
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
  };
}

function parallelStripLayout(row, points, widths) {
  let edges = identifyTransverseEdges(row, points);
  if (!edges) return null;
  if (edges.source === 'geometry') {
    const fallbackAxis = principalAxis(points);
    const startMid = interpolate(
      points[edges.start],
      points[(edges.start + 1) % points.length],
      0.5,
    );
    const endMid = interpolate(points[edges.end], points[(edges.end + 1) % points.length], 0.5);
    if ((endMid.x - startMid.x) * fallbackAxis.x + (endMid.y - startMid.y) * fallbackAxis.y < 0) {
      edges = { ...edges, start: edges.end, end: edges.start };
    }
  }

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
      place: formatPlace(index),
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
  const points = normalisePolygonPoints(sourcePoints);
  const count = Math.max(1, Math.floor(Number(graveCount) || 1));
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

  const axis = numberingAxis(row, sourcePoints, principalAxis(points));
  const project = (point) => point.x * axis.x + point.y * axis.y;
  const projections = points.map(project);
  const min = Math.min(...projections);
  const max = Math.max(...projections);
  const resolvedWidths = normaliseWidths(widths, count);
  const parallelGraves = parallelStripLayout(row, points, resolvedWidths);
  if (parallelGraves) {
    return parallelGraves;
  }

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
  if (expectedCount <= values.length) return values;
  return [
    ...values,
    ...Array.from({ length: expectedCount - values.length }, () => DEFAULT_GRAVE_WIDTH),
  ];
}
