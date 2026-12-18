/**
 * Graves are derived polygons inside a row. They are not independent map
 * elements: changing the row changes all of its graves.
 */

import { parsePoints } from '../../../shared/svg/geometry.js';

const DEFAULT_GRAVE_WIDTH = 2.1;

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

function configuredOppositeEdges(row, points) {
  if (points.length !== 4) return null;
  const start = Number(row?.getAttribute?.('data-start') ?? row?.['data-start']);
  const end = Number(row?.getAttribute?.('data-end') ?? row?.['data-end']);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < 0 ||
    start >= points.length ||
    end >= points.length ||
    Math.abs(start - end) !== 2
  ) {
    return null;
  }

  const scale = Math.max(
    1,
    ...points.map((point) => Math.hypot(point.x, point.y)),
    Math.hypot(points[0].x - points[2].x, points[0].y - points[2].y),
    Math.hypot(points[1].x - points[3].x, points[1].y - points[3].y),
  );
  const tolerance = scale * 1e-8;
  const opposite = (first, second) =>
    Math.hypot(
      points[(first + 1) % points.length].x -
        points[first].x +
        (points[(second + 1) % points.length].x - points[second].x),
      points[(first + 1) % points.length].y -
        points[first].y +
        (points[(second + 1) % points.length].y - points[second].y),
    ) <= tolerance;
  return opposite(start, end) ? { start, end } : null;
}

function interpolate(from, to, amount) {
  return {
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
  };
}

function parallelStripLayout(row, points, widths) {
  const edges = configuredOppositeEdges(row, points);
  if (!edges) return null;

  const startA = points[edges.start];
  const startB = points[(edges.start + 1) % points.length];
  const endA = points[edges.end];
  const endB = points[(edges.end + 1) % points.length];
  const normalPairError =
    Math.hypot(endA.x - startA.x, endA.y - startA.y) +
    Math.hypot(endB.x - startB.x, endB.y - startB.y);
  const reversedPairError =
    Math.hypot(endB.x - startA.x, endB.y - startA.y) +
    Math.hypot(endA.x - startB.x, endA.y - startB.y);
  const endForStartA = normalPairError <= reversedPairError ? endA : endB;
  const endForStartB = normalPairError <= reversedPairError ? endB : endA;
  const total = widths.reduce((sum, width) => sum + width, 0);
  let cumulative = 0;

  return widths.map((width, index) => {
    const lo = cumulative / total;
    cumulative += width;
    const hi = cumulative / total;
    return {
      place: formatPlace(index),
      placeIndex: index,
      width,
      points: [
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

  const axis = numberingAxis(row, sourcePoints, principalAxis(points));
  const project = (point) => point.x * axis.x + point.y * axis.y;
  const projections = points.map(project);
  const min = Math.min(...projections);
  const max = Math.max(...projections);
  const resolvedWidths = normaliseWidths(widths, count);
  const parallelGraves = parallelStripLayout(row, points, resolvedWidths);
  if (parallelGraves) {
    return { graves: parallelGraves, axis, min, max, widths: resolvedWidths };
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
  const count = Math.max(1, Math.floor(Number(row?.graveCount ?? row?.['data-grave-count']) || 1));
  const widths = Array.from({ length: count }, () => graveWidth);
  return getGraveLayout(row, count, widths).graves[placeIndex]?.points ?? null;
}

/** Format a sequential place number (1, 2, 3, ...) from a 0-based index. */
export function formatPlace(index) {
  return String(index + 1);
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
  const count = Math.max(
    1,
    Math.floor(Number(row?.graveCount ?? row?.['data-grave-count']) || widths.length),
  );
  return getGraveLayout(row, count, widths).graves;
}

export function saveGraveWidthsToRow(rowElement, graves) {
  rowElement.setAttribute(
    'data-grave-widths',
    graves.map((grave) => grave.width.toFixed(2)).join(','),
  );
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
