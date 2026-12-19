import { formatNumber } from './numbers.js';
import { parsePathCommands } from './geometry.js';

const CURVES_ATTRIBUTE = 'data-road-edge-curves';

export function parseRoadProfile(element, centerPoints) {
  const raw = element?.getAttribute?.('data-road-profile');
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) {
        return value
          .map((point) => ({
            x: Number(point.x),
            y: Number(point.y),
            left: Number(point.left),
            right: Number(point.right),
            confidence: point.confidence == null ? 1 : Number(point.confidence),
            locked: Boolean(point.locked),
          }))
          .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
      }
    } catch {
      // Fall through to legacy width attributes.
    }
  }
  const left = positiveNumber(element?.getAttribute?.('data-road-width-left'), null);
  const right = positiveNumber(element?.getAttribute?.('data-road-width-right'), null);
  const width = positiveNumber(element?.getAttribute?.('data-road-width'), 4);
  const leftWidth = left ?? width / 2;
  const rightWidth = right ?? width / 2;
  return (centerPoints ?? []).map((point) => ({
    ...point,
    left: leftWidth,
    right: rightWidth,
    confidence: positiveNumber(element?.getAttribute?.('data-road-confidence'), 1),
    locked: false,
  }));
}

export function serializeRoadProfile(profile) {
  return JSON.stringify(
    (profile ?? []).map((point) => ({
      x: round(point.x),
      y: round(point.y),
      left: round(point.left),
      right: round(point.right),
      confidence: round(point.confidence == null ? 1 : point.confidence),
      locked: Boolean(point.locked),
    })),
  );
}

export function parseRoadEdgeCurves(element, segmentCount) {
  let raw = {};
  try {
    raw = JSON.parse(element?.getAttribute?.(CURVES_ATTRIBUTE) || '{}');
  } catch {
    raw = {};
  }
  return {
    left: Array.from({ length: segmentCount }, (_, index) => normalizeCurve(raw.left?.[index])),
    right: Array.from({ length: segmentCount }, (_, index) => normalizeCurve(raw.right?.[index])),
  };
}

export function serializeRoadEdgeCurves(curves) {
  return JSON.stringify({
    left: curves.left.map(serializeCurve),
    right: curves.right.map(serializeCurve),
  });
}

export function defaultCurve(start, end) {
  return {
    c1: { x: start.x + (end.x - start.x) / 3, y: start.y + (end.y - start.y) / 3 },
    c2: { x: start.x + ((end.x - start.x) * 2) / 3, y: start.y + ((end.y - start.y) * 2) / 3 },
  };
}

export function roadBoundaryPoints(points, profile, defaultWidth = 4) {
  const resolved = points.map((point, index) => {
    const exact = profile?.find(
      (candidate) =>
        Math.abs(candidate.x - point.x) < 0.01 && Math.abs(candidate.y - point.y) < 0.01,
    );
    return exact ?? interpolateRoadProfile(points, profile, index, defaultWidth);
  });
  const left = [];
  const right = [];
  for (let index = 0; index < points.length; index++) {
    const previous = points[Math.max(0, index - 1)];
    const next = points[Math.min(points.length - 1, index + 1)];
    const tangent = { x: next.x - previous.x, y: next.y - previous.y };
    const length = Math.hypot(tangent.x, tangent.y);
    if (!length) {
      left.push({ ...points[index] });
      right.push({ ...points[index] });
      continue;
    }
    const normal = { x: -tangent.y / length, y: tangent.x / length };
    const widths = resolved[index] ?? { left: defaultWidth / 2, right: defaultWidth / 2 };
    left.push({
      x: points[index].x + normal.x * widths.left,
      y: points[index].y + normal.y * widths.left,
    });
    right.push({
      x: points[index].x - normal.x * widths.right,
      y: points[index].y - normal.y * widths.right,
    });
  }
  return { left, right };
}

export function variableWidthPolygon(points, profile, defaultWidth = 4) {
  if (!points || points.length < 2) return [];
  const boundaries = roadBoundaryPoints(points, profile, defaultWidth);
  return [...boundaries.left, ...[...boundaries.right].reverse()];
}

export function formatRoadSurfacePath(boundaries, curves) {
  const { left, right } = boundaries;
  if (left.length < 2 || right.length < 2) return '';
  let path = `M${formatPoint(left[0])}`;
  path += formatBoundary(left, curves?.left);
  path += `L${formatPoint(right[right.length - 1])}`;
  for (let index = right.length - 2; index >= 0; index--) {
    const curve = curves?.right?.[index];
    path += curve
      ? `C${formatPoint(curve.c2)} ${formatPoint(curve.c1)} ${formatPoint(right[index])}`
      : `L${formatPoint(right[index])}`;
  }
  return `${path}Z`;
}

export function interpolateProfileAt(points, profile, pointIndex) {
  if (!profile?.length) return null;
  if (profile.length === 1) return profile[0];
  const point = points[pointIndex];
  if (!point) return null;
  return profile.reduce((nearest, candidate) =>
    Math.hypot(candidate.x - point.x, candidate.y - point.y) <
    Math.hypot(nearest.x - point.x, nearest.y - point.y)
      ? candidate
      : nearest,
  );
}

export function formatRoadPolygon(points) {
  return points.map((point) => formatPoint(point)).join(' ');
}

export function formatRoadCenterline(points) {
  if (!Array.isArray(points) || points.length < 2) return '';
  return `M${formatPoint(points[0])}${points
    .slice(1)
    .map((point) => `L${formatPoint(point)}`)
    .join('')}`;
}

export function readRoadCenterlineSegments(data) {
  const segments = [];
  let start = null;
  let current = { x: 0, y: 0 };
  for (const { cmd, args } of parsePathCommands(data)) {
    const relative = cmd === cmd.toLowerCase();
    const kind = cmd.toUpperCase();
    const absolute = (index) => ({
      x: relative ? current.x + args[index] : args[index],
      y: relative ? current.y + args[index + 1] : args[index + 1],
    });
    if (kind === 'M') {
      current = absolute(0);
      start = { ...current };
      continue;
    }
    if (kind === 'L') {
      for (let index = 0; index + 1 < args.length; index += 2) {
        const end = absolute(index);
        segments.push({ start: { ...current }, end, cubic: null });
        current = end;
      }
      continue;
    }
    if (kind === 'H') {
      for (const value of args) {
        const end = { x: relative ? current.x + value : value, y: current.y };
        segments.push({ start: { ...current }, end, cubic: null });
        current = end;
      }
      continue;
    }
    if (kind === 'V') {
      for (const value of args) {
        const end = { x: current.x, y: relative ? current.y + value : value };
        segments.push({ start: { ...current }, end, cubic: null });
        current = end;
      }
      continue;
    }
    if (kind === 'Q') {
      for (let index = 0; index + 3 < args.length; index += 4) {
        const control = {
          x: relative ? current.x + args[index] : args[index],
          y: relative ? current.y + args[index + 1] : args[index + 1],
        };
        const end = {
          x: relative ? current.x + args[index + 2] : args[index + 2],
          y: relative ? current.y + args[index + 3] : args[index + 3],
        };
        segments.push({
          start: { ...current },
          end,
          cubic: {
            c1: {
              x: current.x + ((control.x - current.x) * 2) / 3,
              y: current.y + ((control.y - current.y) * 2) / 3,
            },
            c2: {
              x: end.x + ((control.x - end.x) * 2) / 3,
              y: end.y + ((control.y - end.y) * 2) / 3,
            },
          },
        });
        current = end;
      }
      continue;
    }
    if (kind === 'C') {
      for (let index = 0; index + 5 < args.length; index += 6) {
        const c1 = {
          x: relative ? current.x + args[index] : args[index],
          y: relative ? current.y + args[index + 1] : args[index + 1],
        };
        const c2 = {
          x: relative ? current.x + args[index + 2] : args[index + 2],
          y: relative ? current.y + args[index + 3] : args[index + 3],
        };
        const end = {
          x: relative ? current.x + args[index + 4] : args[index + 4],
          y: relative ? current.y + args[index + 5] : args[index + 5],
        };
        segments.push({ start: { ...current }, end, cubic: { c1, c2 } });
        current = end;
      }
      continue;
    }
    if (kind === 'Z' && start) {
      if (Math.hypot(current.x - start.x, current.y - start.y) > 0.0001) {
        segments.push({ start: { ...current }, end: start, cubic: null });
      }
      current = start;
    }
  }
  return segments;
}

function centerlinePoints(segments) {
  if (!segments.length) return [];
  const points = [{ ...segments[0].start }];
  for (const segment of segments) points.push({ ...segment.end });
  return points;
}

function cubicDerivatives(segment) {
  if (!segment.cubic)
    return {
      start: { x: segment.end.x - segment.start.x, y: segment.end.y - segment.start.y },
      end: { x: segment.end.x - segment.start.x, y: segment.end.y - segment.start.y },
    };
  return {
    start: {
      x: 3 * (segment.cubic.c1.x - segment.start.x),
      y: 3 * (segment.cubic.c1.y - segment.start.y),
    },
    end: {
      x: 3 * (segment.end.x - segment.cubic.c2.x),
      y: 3 * (segment.end.y - segment.cubic.c2.y),
    },
  };
}

function derivativeNormal(vector) {
  const length = Math.hypot(vector.x, vector.y);
  if (!length) return { x: 0, y: 0 };
  return { x: -vector.y / length, y: vector.x / length };
}

function offsetPoint(point, normal, distance) {
  return { x: point.x + normal.x * distance, y: point.y + normal.y * distance };
}

export function addDerivedRoadSurfaces(doc) {
  const NS = doc.documentElement.namespaceURI || 'http://www.w3.org/2000/svg';
  for (const layer of Array.from(doc.documentElement.childNodes)) {
    if (layer.nodeType !== 1) continue;
    const kind = layer.getAttribute('data-layer');
    if (kind !== 'roads' && kind !== 'pathways') continue;
    for (const road of Array.from(layer.childNodes)) {
      if (road.nodeType !== 1 || road.nodeName !== 'path') continue;
      if (road.getAttribute('data-derived-role') === 'surface') continue;
      const segments = readRoadCenterlineSegments(road.getAttribute('d'));
      const points = centerlinePoints(segments);
      if (points.length < 2) continue;
      const profile = parseRoadProfile(road, points);
      const boundaries = roadBoundaryPoints(points, profile);
      const curves = parseRoadEdgeCurves(road, points.length - 1);
      for (let index = 0; index < segments.length; index++) {
        const segment = segments[index];
        if (!segment.cubic) continue;
        const widthBefore = interpolateProfileAt(points, profile, index);
        const widthAfter = interpolateProfileAt(points, profile, index + 1);
        const derivatives = cubicDerivatives(segment);
        for (const side of ['left', 'right']) {
          if (curves[side][index]) continue;
          const sign = side === 'left' ? 1 : -1;
          const beforeWidth = side === 'left' ? widthBefore?.left : widthBefore?.right;
          const afterWidth = side === 'left' ? widthAfter?.left : widthAfter?.right;
          curves[side][index] = {
            c1: offsetPoint(
              segment.cubic.c1,
              derivativeNormal(derivatives.start),
              sign * (beforeWidth ?? 2),
            ),
            c2: offsetPoint(
              segment.cubic.c2,
              derivativeNormal(derivatives.end),
              sign * (afterWidth ?? 2),
            ),
          };
        }
      }
      const surface = doc.createElementNS(NS, 'path');
      surface.setAttribute('d', formatRoadSurfacePath(boundaries, curves));
      surface.setAttribute('data-kind', road.getAttribute('data-kind') || kind.slice(0, -1));
      surface.setAttribute('data-derived-role', 'surface');
      surface.setAttribute('data-source-road', road.getAttribute('id') || '');
      road.parentNode.insertBefore(surface, road);
    }
  }
  return doc;
}

function interpolateRoadProfile(points, profile, index, defaultWidth) {
  if (!profile?.length) {
    return { left: defaultWidth / 2, right: defaultWidth / 2, confidence: 1 };
  }
  const target = points[index];
  if (index === 0) return profile[0];
  if (index === points.length - 1) return profile[profile.length - 1];
  let before = 0;
  let after = profile.length - 1;
  for (let index = 0; index < profile.length - 1; index++) {
    const candidate = distanceToSegment(profile[index], profile[index + 1], target);
    const current = distanceToSegment(profile[before], profile[after], target);
    if (candidate <= current) {
      before = index;
      after = index + 1;
    }
  }
  const start = profile[before];
  const end = profile[after];
  const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
  if (!lengthSquared) return start;
  const ratio = Math.max(
    0,
    Math.min(
      1,
      ((target.x - start.x) * (end.x - start.x) + (target.y - start.y) * (end.y - start.y)) /
        lengthSquared,
    ),
  );
  return {
    left: start.left + (end.left - start.left) * ratio,
    right: start.right + (end.right - start.right) * ratio,
    confidence: start.confidence + ((end.confidence ?? 1) - (start.confidence ?? 1)) * ratio,
  };
}

function distanceToSegment(start, end, point) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const denominator = dx * dx + dy * dy;
  if (!denominator) return Math.hypot(point.x - start.x, point.y - start.y);
  const ratio = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / denominator),
  );
  return Math.hypot(point.x - (start.x + ratio * dx), point.y - (start.y + ratio * dy));
}

function formatBoundary(points, curves) {
  let path = '';
  for (let index = 0; index < points.length - 1; index++) {
    const curve = curves?.[index];
    path += curve
      ? `C${formatPoint(curve.c1)} ${formatPoint(curve.c2)} ${formatPoint(points[index + 1])}`
      : `L${formatPoint(points[index + 1])}`;
  }
  return path;
}

function normalizeCurve(curve) {
  if (!curve?.c1 || !curve?.c2) return null;
  const c1 = { x: Number(curve.c1.x), y: Number(curve.c1.y) };
  const c2 = { x: Number(curve.c2.x), y: Number(curve.c2.y) };
  return [c1, c2].every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    ? { c1, c2 }
    : null;
}

function serializeCurve(curve) {
  return curve
    ? {
        c1: { x: round(curve.c1.x), y: round(curve.c1.y) },
        c2: { x: round(curve.c2.x), y: round(curve.c2.y) },
      }
    : null;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function formatPoint(point) {
  return `${formatNumber(point.x)},${formatNumber(point.y)}`;
}

function round(value) {
  return Math.round(Number(value) * 100) / 100;
}

export { CURVES_ATTRIBUTE as ROAD_CURVES_ATTRIBUTE };
