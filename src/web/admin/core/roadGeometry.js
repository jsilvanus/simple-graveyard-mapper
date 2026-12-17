/**
 * Variable-width road geometry.
 *
 * A path centerline is canonical; all edge polygons are derived presentation
 * geometry. Profile entries use: {x,y,left,right,confidence,locked}.
 */

import { formatNumber } from '../../../shared/svg/numbers.js';

export function parseRoadProfile(el, centerPoints) {
  const raw = el?.getAttribute?.('data-road-profile');
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) {
        return value
          .map((p) => ({
            x: Number(p.x),
            y: Number(p.y),
            left: Number(p.left),
            right: Number(p.right),
            confidence: p.confidence == null ? 1 : Number(p.confidence),
            locked: Boolean(p.locked),
          }))
          .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      }
    } catch {
      // Fall through to the legacy fixed-width attributes.
    }
  }

  const left = positiveNumber(el?.getAttribute?.('data-road-width-left'), null);
  const right = positiveNumber(el?.getAttribute?.('data-road-width-right'), null);
  const width = positiveNumber(el?.getAttribute?.('data-road-width'), 4);
  const l = left ?? width / 2;
  const r = right ?? width / 2;
  return (centerPoints ?? []).map((p) => ({
    x: p.x,
    y: p.y,
    left: l,
    right: r,
    confidence: positiveNumber(el?.getAttribute?.('data-road-confidence'), 1),
    locked: false,
  }));
}

export function serializeRoadProfile(profile) {
  return JSON.stringify(
    (profile ?? []).map((p) => ({
      x: round(p.x),
      y: round(p.y),
      left: round(p.left),
      right: round(p.right),
      confidence: round(p.confidence == null ? 1 : p.confidence),
      locked: Boolean(p.locked),
    })),
  );
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function round(n) {
  return Math.round(Number(n) * 100) / 100;
}

export function interpolateProfileAt(points, profile, pointIndex) {
  if (!profile?.length) return null;
  if (profile.length === 1) return profile[0];
  const point = points[pointIndex];
  if (!point) return null;
  let nearest = 0;
  let distance = Infinity;
  for (let i = 0; i < profile.length; i++) {
    const d = Math.hypot(profile[i].x - point.x, profile[i].y - point.y);
    if (d < distance) {
      distance = d;
      nearest = i;
    }
  }
  return profile[nearest];
}

/**
 * Derive a variable-width polygon from an ordered centerline.
 * Returns left-edge points followed by reverse right-edge points.
 */
export function variableWidthPolygon(points, profile, defaultWidth = 4) {
  if (!points || points.length < 2) return [];
  const resolved = points.map((point, index) => {
    const exact = profile?.find(
      (p) => Math.abs(p.x - point.x) < 0.01 && Math.abs(p.y - point.y) < 0.01,
    );
    if (exact) return exact;
    return interpolateRoadProfile(points, profile, index, defaultWidth);
  });

  const left = [];
  const right = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const tangent = { x: next.x - prev.x, y: next.y - prev.y };
    const length = Math.hypot(tangent.x, tangent.y);
    if (!length) {
      left.push({ ...points[i] });
      right.push({ ...points[i] });
      continue;
    }
    const normal = { x: -tangent.y / length, y: tangent.x / length };
    const widths = resolved[i] ?? { left: defaultWidth / 2, right: defaultWidth / 2 };
    left.push({
      x: points[i].x + normal.x * widths.left,
      y: points[i].y + normal.y * widths.left,
    });
    right.push({
      x: points[i].x - normal.x * widths.right,
      y: points[i].y - normal.y * widths.right,
    });
  }
  return [...left, ...right.reverse()];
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
  for (let i = 0; i < profile.length - 1; i++) {
    const cumulativeBefore = distanceAlong(points, i);
    const cumulativeTarget = distanceAlong(points, index);
    void cumulativeBefore;
    void cumulativeTarget;
  }

  // Profile points are normally centerline points. Interpolate by nearest
  // neighbours by Euclidean distance if the centerline has extra simplification.
  let nearestBefore = profile[0];
  let nearestAfter = profile[profile.length - 1];
  for (const p of profile) {
    if (
      Math.hypot(p.x - target.x, p.y - target.y) <
      Math.hypot(nearestBefore.x - target.x, nearestBefore.y - target.y)
    ) {
      nearestBefore = p;
    }
  }
  before = 0;
  after = profile.length - 1;
  if (profile.length > 1) {
    for (let i = 0; i < profile.length - 1; i++) {
      if (
        distanceToSegment(profile[i], profile[i + 1], target) <=
        distanceToSegment(profile[before], profile[after], target)
      ) {
        before = i;
        after = i + 1;
      }
    }
  }
  nearestBefore = profile[before];
  nearestAfter = profile[after];
  const segmentLength = Math.hypot(
    nearestAfter.x - nearestBefore.x,
    nearestAfter.y - nearestBefore.y,
  );
  if (!segmentLength) return nearestBefore;
  const a = Math.max(
    0,
    Math.min(
      1,
      ((target.x - nearestBefore.x) * (nearestAfter.x - nearestBefore.x) +
        (target.y - nearestBefore.y) * (nearestAfter.y - nearestBefore.y)) /
        (segmentLength * segmentLength),
    ),
  );
  return {
    left: nearestBefore.left + (nearestAfter.left - nearestBefore.left) * a,
    right: nearestBefore.right + (nearestAfter.right - nearestBefore.right) * a,
    confidence: nearestBefore.confidence + (nearestAfter.confidence - nearestBefore.confidence) * a,
  };
}

function distanceAlong(points, index) {
  let d = 0;
  for (let i = 1; i <= index; i++)
    d += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return d;
}

function distanceToSegment(a, b, p) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const denom = abx * abx + aby * aby;
  if (!denom) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / denom));
  const x = a.x + t * abx;
  const y = a.y + t * aby;
  return Math.hypot(p.x - x, p.y - y);
}

export function formatRoadPolygon(points) {
  return points.map((p) => `${formatNumber(p.x)},${formatNumber(p.y)}`).join(' ');
}
