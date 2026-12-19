import { formatNumber } from './numbers.js';

const POINTS_ATTRIBUTE = 'data-shape-points';
const CURVES_ATTRIBUTE = 'data-curve-edges';

export function getClosedShapePoints(element) {
  if (element?.nodeName === 'polygon') return parsePointString(element.getAttribute('points'));
  const raw = element?.getAttribute?.(POINTS_ATTRIBUTE);
  if (!raw) return [];
  try {
    const points = JSON.parse(raw);
    return Array.isArray(points)
      ? points.map((point) => ({ x: Number(point.x), y: Number(point.y) }))
      : [];
  } catch {
    return [];
  }
}

export function parseCurveEdges(element, pointCount) {
  const raw = element?.getAttribute?.(CURVES_ATTRIBUTE);
  let value = [];
  if (raw) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = [];
    }
  }
  return Array.from({ length: pointCount }, (_, index) => normalizeCurve(value?.[index]));
}

export function serializePoints(points) {
  return JSON.stringify(points.map((point) => ({ x: round(point.x), y: round(point.y) })));
}

export function serializeCurveEdges(edges) {
  return JSON.stringify(
    edges.map((curve) =>
      curve
        ? {
            c1: { x: round(curve.c1.x), y: round(curve.c1.y) },
            c2: { x: round(curve.c2.x), y: round(curve.c2.y) },
          }
        : null,
    ),
  );
}

export function formatClosedShapePath(points, edges) {
  if (points.length < 2) return '';
  let path = `M${formatPoint(points[0])}`;
  for (let index = 0; index < points.length; index++) {
    const next = points[(index + 1) % points.length];
    const curve = edges?.[index];
    path += curve
      ? `C${formatPoint(curve.c1)} ${formatPoint(curve.c2)} ${formatPoint(next)}`
      : `L${formatPoint(next)}`;
  }
  return `${path}Z`;
}

export function defaultCurve(start, end) {
  return {
    c1: { x: start.x + (end.x - start.x) / 3, y: start.y + (end.y - start.y) / 3 },
    c2: { x: start.x + ((end.x - start.x) * 2) / 3, y: start.y + ((end.y - start.y) * 2) / 3 },
  };
}

export function isCurvedShape(element) {
  return element?.nodeName === 'path' && Boolean(element.getAttribute(POINTS_ATTRIBUTE));
}

function normalizeCurve(curve) {
  if (!curve?.c1 || !curve?.c2) return null;
  const c1 = { x: Number(curve.c1.x), y: Number(curve.c1.y) };
  const c2 = { x: Number(curve.c2.x), y: Number(curve.c2.y) };
  return Number.isFinite(c1.x) &&
    Number.isFinite(c1.y) &&
    Number.isFinite(c2.x) &&
    Number.isFinite(c2.y)
    ? { c1, c2 }
    : null;
}

function parsePointString(value) {
  const numbers = String(value ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const points = [];
  for (let index = 0; index + 1 < numbers.length; index += 2) {
    if (Number.isFinite(numbers[index]) && Number.isFinite(numbers[index + 1])) {
      points.push({ x: numbers[index], y: numbers[index + 1] });
    }
  }
  return points;
}

function formatPoint(point) {
  return `${formatNumber(point.x)},${formatNumber(point.y)}`;
}

function round(value) {
  return Math.round(Number(value) * 100) / 100;
}

export { CURVES_ATTRIBUTE, POINTS_ATTRIBUTE };
