import { sideMidpoint } from './rowEnds.js';
import { placeRange } from './placeRange.js';
import { SvgError } from './errors.js';
import { NUMBER_PATTERN_SOURCE, numberTokens } from './numbers.js';
import { attr, walkElements } from './xml.js';

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ minX: number, minY: number, maxX: number, maxY: number, approximate?: boolean }} Box
 */

const EPSILON = 1e-9;

/**
 * Parses a `points` attribute. A trailing unpaired number is ignored; the
 * validator reports it.
 * @param {string | null | undefined} text
 * @returns {Point[]}
 */
export function parsePoints(text) {
  const nums = numberTokens(text).map(Number);
  const points = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    if (Number.isFinite(nums[i]) && Number.isFinite(nums[i + 1])) {
      points.push({ x: nums[i], y: nums[i + 1] });
    }
  }
  return points;
}

/**
 * Edge `i` runs from point `i` to point `i + 1` (the last edge wraps to point 0).
 * @param {Point[]} points
 * @param {number} i
 * @returns {Point | null} the midpoint, or null for an invalid index
 */
export function edgeMidpoint(points, i) {
  const n = points.length;
  if (!Number.isInteger(i) || i < 0 || i >= n) return null;
  const a = points[i];
  const b = points[(i + 1) % n];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Row centre line: from the midpoint of the start edge to the midpoint of the
 * end edge.
 * @param {Point[]} points
 * @param {number} startEdge
 * @param {number} endEdge
 * @returns {{ a: Point, b: Point } | null}
 */
export function centreLine(points, startEdge, endEdge) {
  // The middle of each whole end, so that an end made of two edges is used in full.
  const a = edgeMidpoint(points, startEdge) ? sideMidpoint(points, startEdge) : null;
  const b = edgeMidpoint(points, endEdge) ? sideMidpoint(points, endEdge) : null;
  return a && b ? { a, b } : null;
}

/**
 * Estimated position of grave `place` on a row (section 3, "Estimated position").
 *
 * `row` is a line row from `index()`, a split pair from `pairRows()`
 * (`{ pair: true, section, line, a, b }`), or several single pieces of one
 * line from `pairRows()` (`{ pieces, section, line }`).
 *
 * - A manual grave point for the same section, line and place always wins.
 *   The slot (burial depth) is ignored: all depths of one place share one
 *   position, so the first manual point in list order is used.
 * - Otherwise, with count `n` and `t = (p - 1) / (n - 1)` (`t = 0.5` when
 *   `n = 1`), the point is `lerp(startMid, endMid, t)`.
 * - `p > n` or `p < 1` gives no point, reason `out_of_range`.
 * - A single row numbers from its place range (`placeRange`): with `from` and
 *   count `n`, the local place is `p - from + 1`. A place below `from` or above
 *   the range gives `out_of_range`. Without a range it uses the row's own count.
 * - A split pair without place ranges uses the midline as the centre line and
 *   the side `a` count (else side `b`). With no midline or no count there is no
 *   point.
 * - When the children of a split pair carry `placeFrom`/`placeTo`, the child
 *   whose range holds `place` is used, with local place `p - placeFrom + 1` and
 *   count `child.count` (else the range length).
 * - Pieces (several single rows of one line): the first piece with a stored
 *   `placeFrom` whose range holds `place`, else the first other piece whose range
 *   holds it, else `out_of_range`; `no_count` when no piece has a range. The
 *   local place is `p - from + 1` within that piece.
 *
 * @param {any} row
 * @param {number} place
 * @param {{ manualPoints?: Array<{ section: string, line: number, place: number, slot: string | null, x: number, y: number }> }} [options]
 * @returns {{ kind: 'manual' | 'estimated' | null, point: Point | null, reason: string | null }}
 */
export function estimatePlace(row, place, { manualPoints = [] } = {}) {
  if (!row) return miss('no_row');
  if (!Number.isInteger(place) || place < 1) return miss('out_of_range');

  const manual = pickManual(manualPoints, row.section, row.line, place);
  if (manual) {
    return { kind: 'manual', point: { x: manual.x, y: manual.y }, reason: null };
  }
  if (row.pieces) return estimatePieces(row.pieces, place);
  if (row.pair) return estimatePair(row, place);
  return estimateSingle(row, place);
}

function estimateSingle(row, place) {
  const range = placeRange(row);
  if (!range) return estimateRow(row, place);
  if (place < range.from || place > range.to) return miss('out_of_range');
  return estimateRow({ ...row, count: range.to - range.from + 1 }, place - range.from + 1);
}

function estimatePieces(pieces, place) {
  const ranged = pieces
    .map((piece) => ({ piece, range: placeRange(piece) }))
    .filter((item) => item.range !== null);
  if (ranged.length === 0) return miss('no_count');
  const holds = (range) => place >= range.from && place <= range.to;
  const hit =
    ranged.find((item) => item.piece.placeFrom != null && holds(item.range)) ??
    ranged.find((item) => holds(item.range));
  if (!hit) return miss('out_of_range');
  const { piece, range } = hit;
  return estimateRow({ ...piece, count: range.to - range.from + 1 }, place - range.from + 1);
}

function pickManual(manualPoints, section, line, place) {
  return (
    manualPoints.find((m) => m.section === section && m.line === line && m.place === place) ?? null
  );
}

function estimatePair(pair, place) {
  const children = [pair.a, pair.b].filter(Boolean);
  const ranged = children.filter((c) => c.placeFrom != null && c.placeTo != null);

  if (ranged.length > 0) {
    const child = ranged.find((c) => place >= c.placeFrom && place <= c.placeTo);
    if (!child) return miss('out_of_range');
    const local = {
      ...child,
      count: child.count ?? child.placeTo - child.placeFrom + 1,
    };
    return estimateRow(local, place - child.placeFrom + 1);
  }

  const count = pair.a?.count ?? pair.b?.count ?? null;
  if (count == null) return miss('no_count');
  const midline = pair.a?.midline ?? pair.b?.midline ?? null;
  if (!midline) return miss('no_midline');
  return interpolate({ a: midline[0], b: midline[1] }, count, place);
}

function estimateRow(row, place) {
  const centre = centreLine(row.points ?? [], row.start, row.end);
  if (!centre) return miss('no_geometry');
  if (row.count == null) return miss('no_count');
  return interpolate(centre, row.count, place);
}

function interpolate(centre, count, place) {
  if (!Number.isInteger(count) || count < 1) return miss('no_count');
  if (place > count) return miss('out_of_range');
  const t = count === 1 ? 0.5 : (place - 1) / (count - 1);
  return {
    kind: 'estimated',
    point: {
      x: centre.a.x + (centre.b.x - centre.a.x) * t,
      y: centre.a.y + (centre.b.y - centre.a.y) * t,
    },
    reason: null,
  };
}

function miss(reason) {
  return { kind: null, point: null, reason };
}

/**
 * Even-odd point-in-polygon test (ray casting).
 * @param {Point} point
 * @param {Point[]} polygon
 * @returns {boolean}
 */
export function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    const crosses = a.y > point.y !== b.y > point.y;
    if (crosses && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Axis-aligned bounding box of a point list.
 * @param {Point[]} points
 * @returns {Box | null}
 */
export function bbox(points) {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Splits a polygon into two halves along its long axis.
 *
 * The long axis is the principal direction of the vertex cloud. The midline is
 * the chord of the polygon along that axis through its centroid. `a` is the
 * half on the left of the axis direction, `b` the half on the right. Works for
 * convex polygons such as rectangles and slightly rotated quadrilaterals.
 *
 * @param {Point[]} points
 * @returns {{ a: Point[], b: Point[], midline: [Point, Point] }}
 */
export function splitPolygon(points) {
  if (points.length < 3) {
    throw new TypeError('splitPolygon needs at least 3 points');
  }
  const n = points.length;
  const origin = {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  };

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.x - origin.x;
    const dy = p.y - origin.y;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dir = { x: Math.cos(angle), y: Math.sin(angle) };

  // Signed offset from the axis line: positive on the left of `dir`.
  const offset = (p) => dir.x * (p.y - origin.y) - dir.y * (p.x - origin.x);

  const ends = [];
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const q = points[(i + 1) % n];
    const fp = offset(p);
    const fq = offset(q);
    if (fp === fq) continue;
    if ((fp < 0 && fq < 0) || (fp > 0 && fq > 0)) continue;
    const t = fp / (fp - fq);
    const hit = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
    ends.push((hit.x - origin.x) * dir.x + (hit.y - origin.y) * dir.y);
  }
  if (ends.length < 2) {
    throw new SvgError('polygon does not cross its long axis', { code: 'split' });
  }
  const tMin = Math.min(...ends);
  const tMax = Math.max(...ends);
  const midline = [
    { x: origin.x + dir.x * tMin, y: origin.y + dir.y * tMin },
    { x: origin.x + dir.x * tMax, y: origin.y + dir.y * tMax },
  ];

  return {
    a: clipHalf(points, +1, origin, dir),
    b: clipHalf(points, -1, origin, dir),
    midline,
  };
}

/** Sutherland-Hodgman clip against a half-plane where `fn(p) >= 0` is kept. */
function clipHalfPlane(points, fn) {
  const out = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const cur = points[i];
    const next = points[(i + 1) % n];
    const vc = fn(cur);
    const vn = fn(next);
    if (vc >= 0) out.push(cur);
    if (vc >= 0 !== vn >= 0) {
      const t = vc / (vc - vn);
      out.push({ x: cur.x + (next.x - cur.x) * t, y: cur.y + (next.y - cur.y) * t });
    }
  }
  return dedupe(out);
}

/** Sutherland-Hodgman clip against one side of the axis line. */
function clipHalf(points, side, origin, dir) {
  return clipHalfPlane(points, (p) => side * (dir.x * (p.y - origin.y) - dir.y * (p.x - origin.x)));
}

/**
 * Mathematically divides a polygon into `count` equal-width row strips
 * parallel to its principal (long) axis.
 *
 * @param {Point[]} points
 * @param {number} count integer >= 1
 * @returns {Point[][]}
 */
export function slicePolygon(points, count) {
  if (points.length < 3) throw new TypeError('slicePolygon needs at least 3 points');
  if (!Number.isInteger(count) || count < 1)
    throw new TypeError('count must be a positive integer');
  if (count === 1) return [dedupe(points)];
  const n = points.length;
  const origin = {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  };
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.x - origin.x;
    const dy = p.y - origin.y;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dir = { x: Math.cos(angle), y: Math.sin(angle) };
  const offset = (p) => dir.x * (p.y - origin.y) - dir.y * (p.x - origin.x);
  const offsets = points.map(offset);
  const minOff = Math.min(...offsets);
  const maxOff = Math.max(...offsets);
  if (maxOff <= minOff) throw new SvgError('polygon has zero width', { code: 'split' });

  const strips = [];
  for (let k = 0; k < count; k++) {
    const lo = minOff + ((maxOff - minOff) * k) / count;
    const hi = minOff + ((maxOff - minOff) * (k + 1)) / count;
    let strip = clipHalfPlane(points, (p) => offset(p) - lo);
    strip = clipHalfPlane(strip, (p) => hi - offset(p));
    if (strip.length < 3) {
      throw new SvgError('polygon could not be sliced cleanly', { code: 'split' });
    }
    strips.push(strip);
  }
  return strips;
}

function dedupe(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > EPSILON || Math.abs(last.y - p.y) > EPSILON) {
      out.push(p);
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.abs(first.x - last.x) > EPSILON || Math.abs(first.y - last.y) > EPSILON) break;
    out.pop();
  }
  return out;
}

const ARG_COUNT = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER_STICKY = new RegExp(NUMBER_PATTERN_SOURCE, 'y');
const FLAG_STICKY = /[01]/y;

/**
 * Tokenises SVG path data into `{ cmd, args }` records. Implicit repeats are
 * expanded (an implicit `M` repeat becomes `L`). Arc flags are read as single
 * characters, so compact forms such as `a1 1 0 00.5.5` parse.
 * @param {string} d
 * @returns {Array<{ cmd: string, args: number[] }>}
 */
export function parsePathCommands(d) {
  const text = String(d ?? '');
  const out = [];
  let i = 0;
  let cmd = null;

  const skip = () => {
    while (i < text.length && /[\s,]/.test(text[i])) i++;
  };
  const readNumber = () => {
    skip();
    NUMBER_STICKY.lastIndex = i;
    const m = NUMBER_STICKY.exec(text);
    if (!m) throw malformedPath();
    i = NUMBER_STICKY.lastIndex;
    return Number(m[0]);
  };
  const readFlag = () => {
    skip();
    FLAG_STICKY.lastIndex = i;
    const m = FLAG_STICKY.exec(text);
    if (!m) throw malformedPath();
    i = FLAG_STICKY.lastIndex;
    return Number(m[0]);
  };

  for (;;) {
    skip();
    if (i >= text.length) break;
    const ch = text[i];
    if (/[A-Za-z]/.test(ch)) {
      if (!Object.hasOwn(ARG_COUNT, ch.toUpperCase())) throw malformedPath();
      cmd = ch;
      i++;
      if (cmd === 'Z' || cmd === 'z') {
        out.push({ cmd, args: [] });
        continue;
      }
    } else if (cmd === null || cmd === 'Z' || cmd === 'z') {
      throw malformedPath();
    }

    const upper = cmd.toUpperCase();
    const args = [];
    for (let k = 0; k < ARG_COUNT[upper]; k++) {
      args.push(upper === 'A' && (k === 3 || k === 4) ? readFlag() : readNumber());
    }
    out.push({ cmd, args });
    if (cmd === 'M') cmd = 'L';
    else if (cmd === 'm') cmd = 'l';
  }
  return out;
}

function malformedPath() {
  return new SvgError('malformed path data', { code: 'path' });
}

/**
 * Bounding box of path data, absolute and relative commands included. Curves
 * use their control points, so the box contains the curve. Arc commands use
 * only their end point and set `approximate: true`.
 * @param {string} d
 * @returns {Box | null} null when the path has no coordinates
 */
export function pathBounds(d) {
  const cmds = parsePathCommands(d);
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCubic = null;
  let lastQuad = null;
  let approximate = false;
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  let any = false;
  const add = (x, y) => {
    any = true;
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
  };

  for (const { cmd, args } of cmds) {
    const rel = cmd !== cmd.toUpperCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    let nextCubic = null;
    let nextQuad = null;

    switch (cmd.toUpperCase()) {
      case 'M':
        cx = args[0] + ox;
        cy = args[1] + oy;
        sx = cx;
        sy = cy;
        add(cx, cy);
        break;
      case 'L':
        cx = args[0] + ox;
        cy = args[1] + oy;
        add(cx, cy);
        break;
      case 'H':
        cx = args[0] + ox;
        add(cx, cy);
        break;
      case 'V':
        cy = args[0] + oy;
        add(cx, cy);
        break;
      case 'C': {
        const x1 = args[0] + ox;
        const y1 = args[1] + oy;
        const x2 = args[2] + ox;
        const y2 = args[3] + oy;
        cx = args[4] + ox;
        cy = args[5] + oy;
        add(x1, y1);
        add(x2, y2);
        add(cx, cy);
        nextCubic = [x2, y2];
        break;
      }
      case 'S': {
        const [x1, y1] = lastCubic ? [2 * cx - lastCubic[0], 2 * cy - lastCubic[1]] : [cx, cy];
        const x2 = args[0] + ox;
        const y2 = args[1] + oy;
        cx = args[2] + ox;
        cy = args[3] + oy;
        add(x1, y1);
        add(x2, y2);
        add(cx, cy);
        nextCubic = [x2, y2];
        break;
      }
      case 'Q': {
        const x1 = args[0] + ox;
        const y1 = args[1] + oy;
        cx = args[2] + ox;
        cy = args[3] + oy;
        add(x1, y1);
        add(cx, cy);
        nextQuad = [x1, y1];
        break;
      }
      case 'T': {
        const [x1, y1] = lastQuad ? [2 * cx - lastQuad[0], 2 * cy - lastQuad[1]] : [cx, cy];
        cx = args[0] + ox;
        cy = args[1] + oy;
        add(x1, y1);
        add(cx, cy);
        nextQuad = [x1, y1];
        break;
      }
      case 'A':
        approximate = true;
        cx = args[5] + ox;
        cy = args[6] + oy;
        add(cx, cy);
        break;
      case 'Z':
        cx = sx;
        cy = sy;
        break;
      default:
        break;
    }
    lastCubic = nextCubic;
    lastQuad = nextQuad;
  }

  if (!any) return null;
  return { ...box, approximate };
}

function pointSegDist(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= EPSILON) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function strictlyInside(p, poly, eps) {
  if (!pointInPolygon(p, poly)) return false;
  for (let i = 0; i < poly.length; i++) {
    if (pointSegDist(p, poly[i], poly[(i + 1) % poly.length]) <= eps) return false;
  }
  return true;
}

function segmentsCrossProperly(a1, a2, b1, b2, eps) {
  const d1x = a2.x - a1.x;
  const d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x;
  const d2y = b2.y - b1.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) <= EPSILON) return false;
  const rx = b1.x - a1.x;
  const ry = b1.y - a1.y;
  const t = (rx * d2y - ry * d2x) / denom;
  const u = (rx * d1y - ry * d1x) / denom;
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps;
}

/**
 * True when two polygons overlap with positive area (touching edges or corners
 * within `eps` do not count as an overlap).
 *
 * @param {Point[]} ptsA
 * @param {Point[]} ptsB
 * @param {number} [eps]
 * @returns {boolean}
 */
export function polygonsOverlap(ptsA, ptsB, eps = 1e-3) {
  if (ptsA.length < 3 || ptsB.length < 3) return false;
  const boxA = bbox(ptsA);
  const boxB = bbox(ptsB);
  if (
    boxA.maxX <= boxB.minX + eps ||
    boxB.maxX <= boxA.minX + eps ||
    boxA.maxY <= boxB.minY + eps ||
    boxB.maxY <= boxA.minY + eps
  ) {
    return false;
  }
  for (let i = 0; i < ptsA.length; i++) {
    const a1 = ptsA[i];
    const a2 = ptsA[(i + 1) % ptsA.length];
    for (let j = 0; j < ptsB.length; j++) {
      if (segmentsCrossProperly(a1, a2, ptsB[j], ptsB[(j + 1) % ptsB.length], 1e-4)) {
        return true;
      }
    }
  }
  for (let i = 0; i < ptsA.length; i++) {
    const a1 = ptsA[i];
    const a2 = ptsA[(i + 1) % ptsA.length];
    if (strictlyInside(a1, ptsB, eps)) return true;
    if (strictlyInside({ x: (a1.x + a2.x) / 2, y: (a1.y + a2.y) / 2 }, ptsB, eps)) return true;
  }
  for (let j = 0; j < ptsB.length; j++) {
    const b1 = ptsB[j];
    const b2 = ptsB[(j + 1) % ptsB.length];
    if (strictlyInside(b1, ptsA, eps)) return true;
    if (strictlyInside({ x: (b1.x + b2.x) / 2, y: (b1.y + b2.y) / 2 }, ptsA, eps)) return true;
  }
  const cA = {
    x: ptsA.reduce((s, p) => s + p.x, 0) / ptsA.length,
    y: ptsA.reduce((s, p) => s + p.y, 0) / ptsA.length,
  };
  const cB = {
    x: ptsB.reduce((s, p) => s + p.x, 0) / ptsB.length,
    y: ptsB.reduce((s, p) => s + p.y, 0) / ptsB.length,
  };
  return strictlyInside(cA, ptsB, eps) || strictlyInside(cB, ptsA, eps);
}

function pathVertices(d) {
  const cmds = parsePathCommands(d ?? '');
  const pts = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (const { cmd, args } of cmds) {
    const rel = cmd !== cmd.toUpperCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    switch (cmd.toUpperCase()) {
      case 'M':
        cx = args[0] + ox;
        cy = args[1] + oy;
        sx = cx;
        sy = cy;
        pts.push({ x: cx, y: cy });
        break;
      case 'L':
        cx = args[0] + ox;
        cy = args[1] + oy;
        pts.push({ x: cx, y: cy });
        break;
      case 'H':
        cx = args[0] + ox;
        pts.push({ x: cx, y: cy });
        break;
      case 'V':
        cy = args[0] + oy;
        pts.push({ x: cx, y: cy });
        break;
      case 'C':
        cx = args[4] + ox;
        cy = args[5] + oy;
        pts.push({ x: cx, y: cy });
        break;
      case 'S':
      case 'Q':
        cx = args[2] + ox;
        cy = args[3] + oy;
        pts.push({ x: cx, y: cy });
        break;
      case 'T':
      case 'A':
        cx = args[cmd.toUpperCase() === 'A' ? 5 : 0] + ox;
        cy = args[cmd.toUpperCase() === 'A' ? 6 : 1] + oy;
        pts.push({ x: cx, y: cy });
        break;
      case 'Z':
        cx = sx;
        cy = sy;
        break;
      default:
        break;
    }
  }
  return pts;
}

/**
 * Checks two separate hierarchies for overlapping polygons:
 * 1) `sectionOverlaps`: overlapping shapes with `data-kind="section"`
 * 2) `lineOverlaps`: overlapping shapes with `data-kind="line"`
 *
 * @param {any} doc
 * @returns {{
 *   sectionOverlaps: Array<{ a: { id: string, label: string }, b: { id: string, label: string } }>,
 *   lineOverlaps: Array<{ a: { id: string, label: string }, b: { id: string, label: string } }>,
 * }}
 */
export function findOverlaps(doc) {
  const sections = [];
  const lines = [];
  for (const el of walkElements(doc.documentElement)) {
    const kind = attr(el, 'data-kind');
    if (kind !== 'section' && kind !== 'line') continue;
    const id = attr(el, 'id') ?? '';
    const pts =
      el.nodeName === 'polygon'
        ? parsePoints(attr(el, 'points'))
        : el.nodeName === 'path'
          ? pathVertices(attr(el, 'd'))
          : [];
    if (pts.length < 3) continue;
    if (kind === 'section') {
      sections.push({ id, label: attr(el, 'data-section') ?? id, pts });
    } else {
      const label = `${attr(el, 'data-section') ?? ''}.${attr(el, 'data-line') ?? ''}`;
      lines.push({ id, label, pts });
    }
  }
  const collectPairs = (list) => {
    const pairs = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (polygonsOverlap(list[i].pts, list[j].pts)) {
          pairs.push({
            a: { id: list[i].id, label: list[i].label },
            b: { id: list[j].id, label: list[j].label },
          });
        }
      }
    }
    return pairs;
  };
  return {
    sectionOverlaps: collectPairs(sections),
    lineOverlaps: collectPairs(lines),
  };
}
