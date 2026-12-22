/**
 * Pure helpers for AI row suggestions: the rough outline of a row from the server's rectangle,
 * the start of numbering at the first grave, the reasons to check a row, overlap tests against
 * the map, and one undoable command that adds all accepted rows. Nothing here touches the page.
 *
 * Corners are four `{ x, y }` points around the row in order. Rectangles from the server are
 * `{ x0, y0, x1, y1 }` in map coordinates.
 */

import { walkElements } from '../../../shared/svg/xml.js';
import { createRowCommand, allocateLineNumber } from './lineOps.js';
import { getPoints, resolve } from './editOps.js';
import { chooseRowEnds, sideMidpoint } from '../../../shared/svg/rowEnds.js';
import {
  estimateGraveCount,
  fitGraveRow,
  runsAgainstAxis,
  widthsFromLines,
} from './graveRectDetect.js';

/** Angles this close to 0 or 90 degrees use the box itself. */
const AXIS_TOLERANCE_DEG = 2;
/** Near 45 degrees the rotated solve is singular: |cos 2a| below this uses the box. */
const DIAGONAL_EPSILON = 0.05;
/** A row overlaps an existing row when this share of the smaller area is shared. */
const ROW_OVERLAP_SHARE = 0.25;
/** Two suggestions are the same row when this share of the smaller area is shared. */
const SUGGESTION_OVERLAP_SHARE = 0.5;
/** Boxes below this intersection-over-union count as moved. */
const MIN_CORNER_IOU = 0.6;
/** Rows with a longer side below this ratio to the shorter one have no clear long axis. */
const OBLONG_RATIO = 1.2;

const FIRST_GRAVE_SIDES = ['left', 'right', 'top', 'bottom'];

/** @param {{ x: number, y: number }} p */
const copy = (p) => ({ x: p.x, y: p.y });
const dist = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });

/** The unsigned tilt of a direction from horizontal, folded into 0..90 degrees. */
function foldedAngle(dx, dy) {
  const deg = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 180;
  return Math.min(deg, 180 - deg);
}

function boxCorners(rect) {
  const { x0, y0, x1, y1 } = rect;
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/**
 * Four corners of a row from its enclosing box and its tilt. Near 0 or 90 degrees the box itself
 * is the row. Otherwise the rotated rectangle whose bounding box is `rect` is solved:
 * W = L cos a + H sin a and B = L sin a + H cos a, with a = |angle|. The corners run along the
 * long side first (p0 to p1), and the rectangle is rotated by the sign of the angle (clockwise
 * positive, as on screen).
 *
 * @param {{ x0: number, y0: number, x1: number, y1: number }} rect
 * @param {number} angleDeg tilt of the long side from horizontal, clockwise positive
 * @returns {{ x: number, y: number }[]}
 */
export function roughQuad(rect, angleDeg) {
  const box = boxCorners(rect);
  const deg = Math.abs(Number(angleDeg));
  if (!(deg >= AXIS_TOLERANCE_DEG && deg <= 90 - AXIS_TOLERANCE_DEG)) return box;
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const det = Math.cos(2 * a);
  if (Math.abs(det) < DIAGONAL_EPSILON) return box;
  const W = rect.x1 - rect.x0;
  const B = rect.y1 - rect.y0;
  const L = (W * c - B * s) / det;
  const H = (B * c - W * s) / det;
  if (!(L > 0 && H > 0)) return box;
  const sign = angleDeg < 0 ? -1 : 1;
  const ux = c;
  const uy = sign * s;
  const vx = -uy;
  const vy = ux;
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const at = (along, across) => ({
    x: cx + along * ux + across * vx,
    y: cy + along * uy + across * vy,
  });
  return [at(-L / 2, -H / 2), at(L / 2, -H / 2), at(L / 2, H / 2), at(-L / 2, H / 2)];
}

/** Edge lengths of a quadrilateral: edge i runs from corner i to corner i + 1. */
function edgeLengths(corners) {
  return [0, 1, 2, 3].map((i) => dist(corners[i], corners[(i + 1) % 4]));
}

/**
 * The pair of opposite sides a row runs along (its long direction), by the rule the rows always
 * used: the longer pair when the row is clearly oblong, else the pair whose direction is closer
 * to `angleDeg`. Pair 0 is edges 0 and 2; pair 1 is edges 1 and 3. The ends are the other pair.
 *
 * @param {{ x: number, y: number }[]} corners
 * @param {number} [angleDeg]
 * @returns {0 | 1}
 */
export function alongPairOf(corners, angleDeg = 0) {
  const p = corners;
  const e = edgeLengths(p);
  const longPair = e[0] + e[2];
  const shortPair = e[1] + e[3];
  if (longPair >= OBLONG_RATIO * shortPair) return 0;
  if (shortPair >= OBLONG_RATIO * longPair) return 1;
  const wanted = Math.abs(Number(angleDeg) || 0);
  const off0 = Math.abs(foldedAngle(p[1].x - p[0].x, p[1].y - p[0].y) - wanted);
  const off1 = Math.abs(foldedAngle(p[2].x - p[1].x, p[2].y - p[1].y) - wanted);
  return off0 <= off1 ? 0 : 1;
}

/**
 * Orders the corners so that p0 -> p1 runs along the row from the first grave's end to the last
 * grave, and p3 lies beside p0. Then edge 3 (p3-p0) is the start side and edge 1 (p1-p2) the end
 * side, which is what `data-start="3"` and `data-end="1"` store.
 *
 * The axis is the pair of sides the row runs along (see alongPairOf). Pass `along` (0 or 1) to
 * use a chosen axis instead of the rule. The first grave must fit that axis: left or right for a
 * flat row, top or bottom for a steep one. Otherwise, or for `unknown`, the reading order is kept
 * and `known` is false.
 *
 * @param {{ x: number, y: number }[]} corners
 * @param {'left'|'right'|'top'|'bottom'|'unknown'|null|undefined} firstGrave
 * @param {number} [angleDeg] tilt used to pick the axis of a near-square row
 * @param {0 | 1 | null} [along] the chosen axis (pair of sides), or null for the rule
 * @returns {{ corners: { x: number, y: number }[], known: boolean }}
 */
export function startAtFirstGrave(corners, firstGrave, angleDeg = 0, along = null) {
  const p = corners.map(copy);
  const unchanged = { corners: p, known: false };
  const pair = along === 0 || along === 1 ? along : alongPairOf(p, angleDeg);
  const axisStart = p[pair];
  const axisEnd = p[(pair + 1) % 4];
  const flat = Math.abs(axisEnd.x - axisStart.x) >= Math.abs(axisEnd.y - axisStart.y);
  const fits =
    (flat && (firstGrave === 'left' || firstGrave === 'right')) ||
    (!flat && (firstGrave === 'top' || firstGrave === 'bottom'));
  if (!fits || !FIRST_GRAVE_SIDES.includes(firstGrave)) return unchanged;

  // Two candidate rotations start at the two short sides of the chosen pair.
  const candidates = [pair, (pair + 2) % 4].map((k) => ({
    k,
    side: mid(p[(k + 3) % 4], p[k]),
  }));
  const score = (side) =>
    firstGrave === 'left'
      ? side.x
      : firstGrave === 'right'
        ? -side.x
        : firstGrave === 'top'
          ? side.y
          : -side.y;
  candidates.sort((a, b) => score(a.side) - score(b.side));
  const k = candidates[0].k;
  return {
    corners: [0, 1, 2, 3].map((i) => copy(p[(k + i) % 4])),
    known: true,
  };
}

/** Area of a simple polygon (shoelace), always positive. */
function polygonArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return Math.abs(sum) / 2;
}

/**
 * Area shared by a polygon (may be concave) and a convex clip polygon, by Sutherland-Hodgman
 * clipping of the subject against each edge of the clip polygon.
 */
function intersectionArea(subject, clip) {
  const signed = signedArea(clip);
  const window = signed < 0 ? [...clip].reverse() : clip;
  let output = subject.map(copy);
  for (let i = 0; i < window.length && output.length > 0; i++) {
    const a = window[i];
    const b = window[(i + 1) % window.length];
    const inside = (p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
    const input = output;
    output = [];
    for (let j = 0; j < input.length; j++) {
      const cur = input[j];
      const prev = input[(j + input.length - 1) % input.length];
      const curIn = inside(cur);
      const prevIn = inside(prev);
      if (curIn !== prevIn) {
        const dx = cur.x - prev.x;
        const dy = cur.y - prev.y;
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const denom = ex * dy - ey * dx;
        const t = denom === 0 ? 0 : (ex * (a.y - prev.y) - ey * (a.x - prev.x)) / denom;
        output.push({ x: prev.x + t * dx, y: prev.y + t * dy });
      }
      if (curIn) output.push(cur);
    }
  }
  return output.length >= 3 ? polygonArea(output) : 0;
}

function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return sum / 2;
}

/** Share of the smaller area of two polygons that both cover, from 0 to 1. */
function overlapShare(a, b) {
  const smaller = Math.min(polygonArea(a), polygonArea(b));
  if (!(smaller > 0)) return 0;
  return intersectionArea(a, b) / smaller;
}

/**
 * True when the corners cover more than 25 % of the smaller area of an existing row (a polygon,
 * or a curved closed path, in the `data-kind="line"` layer). Slanted neighbours that only touch
 * a corner do not count.
 *
 * @param {any} doc parsed SVG document
 * @param {{ x: number, y: number }[]} corners
 * @returns {boolean}
 */
export function overlapsExistingRow(doc, corners) {
  for (const node of walkElements(doc.documentElement)) {
    if (node.getAttribute('data-kind') !== 'line') continue;
    const points = getPoints(node);
    if (points.length < 3) continue;
    if (overlapShare(points, corners) > ROW_OVERLAP_SHARE) return true;
  }
  return false;
}

/**
 * True when two suggested rows cover more than half of the smaller area of each other.
 *
 * @param {{ x: number, y: number }[]} corners
 * @param {{ x: number, y: number }[]} other
 * @returns {boolean}
 */
export function overlapsSuggestion(corners, other) {
  return overlapShare(corners, other) > SUGGESTION_OVERLAP_SHARE;
}

/**
 * Keeps one of each group of overlapping suggestions: the one with fewer reasons to check (ties
 * keep the earlier one). Items are `{ corners, reasons }`; the order of the rest is kept.
 *
 * @template {{ corners: { x: number, y: number }[], reasons: string[] }} T
 * @param {T[]} items
 * @returns {T[]}
 */
export function keepFewerReasons(items) {
  const order = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.reasons.length - b.item.reasons.length || a.index - b.index);
  const kept = [];
  for (const { item, index } of order) {
    if (!kept.some((k) => overlapsSuggestion(k.item.corners, item.corners))) {
      kept.push({ item, index });
    }
  }
  return kept.sort((a, b) => a.index - b.index).map((k) => k.item);
}

function intersectionOverUnion(a, b) {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
  const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function boundsOf(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/**
 * Why a suggestion should be checked by a person before it is accepted. Returns the count to
 * use (the AI count, or the divider count when the AI gave none) and the reasons, in order.
 *
 * @param {{
 *   suggestion: { graves: number | null, number_low: number | null, number_high: number | null,
 *     first_grave: string, certainty: string, cut_off: boolean, rect: { x0: number, y0: number, x1: number, y1: number } },
 *   corners: { x: number, y: number }[],
 *   cornerConfident: boolean,
 *   dividerCount: number | null,
 *   labelTaken: boolean,
 *   hasSection?: boolean,
 *   startKnown?: boolean,
 * }} input
 * @returns {{ count: number | null, reasons: string[] }}
 */
export function reviewSuggestion({
  suggestion,
  corners,
  cornerConfident,
  dividerCount,
  labelTaken,
  hasSection = true,
  startKnown,
}) {
  const aiCount = suggestion.graves ?? null;
  const divider = dividerCount ?? null;
  const count = aiCount ?? divider;
  const reasons = [];
  if (aiCount !== null && divider !== null && aiCount !== divider) reasons.push('count_differs');
  if (divider === null) reasons.push('count_unread');
  const { number_low: low, number_high: high } = suggestion;
  if (count !== null && low !== null && high !== null && high - low + 1 !== count) {
    reasons.push('numbers_differ');
  }
  if (!cornerConfident) reasons.push('corners_uncertain');
  if (corners && iouBelow(corners, suggestion.rect)) reasons.push('corners_moved');
  if (suggestion.certainty !== 'high') reasons.push('ai_uncertain');
  if (suggestion.cut_off) reasons.push('cut_off');
  const startOk = FIRST_GRAVE_SIDES.includes(suggestion.first_grave) && startKnown !== false;
  if (!startOk) reasons.push('start_unknown');
  if (labelTaken) reasons.push('label_taken');
  if (!hasSection) reasons.push('no_section');
  return { count, reasons };
}

function iouBelow(corners, rect) {
  return intersectionOverUnion(boundsOf(corners), rect) < MIN_CORNER_IOU;
}

/**
 * The start and end edges a suggested row is stored with, and its direction. Both
 * createSuggestedRowsCommand and the grave measuring use this, so the widths are measured
 * along the same direction the row gets. `ends` (when given) is used exactly. Otherwise a known
 * start is stored as start 3, end 1, and an unknown one from the shape (chooseRowEnds).
 *
 * `axis` runs from the middle of the start side to the middle of the end side, the same
 * direction detectGravesForRow uses for a stored row.
 *
 * @param {{ x: number, y: number }[]} corners
 * @param {boolean} [startKnown] false when the first grave was not found (default true)
 * @param {{ start: number, end: number } | null} [ends] the edges to use, if already chosen
 * @returns {{ ends: { start: number, end: number }, axis: { x: number, y: number } }}
 */
export function suggestedRowDirection(corners, startKnown = true, ends = null) {
  const used = ends ?? (startKnown !== false ? { start: 3, end: 1 } : chooseRowEnds(corners));
  const from = sideMidpoint(corners, used.start);
  const to = sideMidpoint(corners, used.end);
  return { ends: used, axis: { x: to.x - from.x, y: to.y - from.y } };
}

/**
 * The divider measuring of a suggested row, in the row's own direction (the one a stored row
 * gets, see suggestedRowDirection). `rowCandidates(corners, axis)` is the editor's divider
 * detection on the map image; the result says whether the widths run against the axis.
 *
 * @param {{ x: number, y: number }[]} corners
 * @param {boolean} [startKnown]
 * @param {(corners: { x: number, y: number }[], axis: { x: number, y: number }) => Promise<any>} rowCandidates
 * @param {{ start: number, end: number } | null} [ends] the stored ends to measure along
 * @returns {Promise<{ axis: { x: number, y: number }, cands: any[] | null, outW: number,
 *   reversed: boolean, dividerCount: number | null }>}
 */
export async function measureSuggestedRow(corners, startKnown, rowCandidates, ends = null) {
  const { axis } = suggestedRowDirection(corners, startKnown, ends);
  const rc = await rowCandidates(corners, axis);
  if (rc.reason) {
    return { axis, cands: null, outW: 0, reversed: false, dividerCount: null };
  }
  return {
    axis,
    cands: rc.cands,
    outW: rc.frame.outW,
    reversed: runsAgainstAxis(rc.frame, axis),
    dividerCount: estimateGraveCount(rc.cands, rc.frame.outW),
  };
}

/** Rows whose longer side is at most this many times the shorter one may run either way. */
export const DEEP_ROW_MAX_RATIO = 2.5;

/**
 * How oblong a row is, from the mean lengths of its opposite sides: the ratio of the longer to
 * the shorter pair, and the pair that is longer (0 or 1, as alongPairOf numbers them).
 *
 * @param {{ x: number, y: number }[]} corners
 * @returns {{ ratio: number, longerPair: 0 | 1 }}
 */
export function rowAspect(corners) {
  const e = edgeLengths(corners);
  const pairA = (e[0] + e[2]) / 2;
  const pairB = (e[1] + e[3]) / 2;
  const long = Math.max(pairA, pairB);
  const short = Math.min(pairA, pairB);
  return { ratio: short > 0 ? long / short : Infinity, longerPair: pairA >= pairB ? 0 : 1 };
}

/**
 * The row's length along an axis: the mean length of the pair of sides that run along it.
 *
 * @param {{ x: number, y: number }[]} corners
 * @param {0 | 1} along
 */
function lengthAlong(corners, along) {
  const e = edgeLengths(corners);
  return (e[along] + e[(along + 2) % 4]) / 2;
}

/**
 * One axis of a row: its corners (ordered for a known start, else as found), whether the first
 * grave fits it, its ends, and the divider measuring along those ends.
 *
 * @param {{ x: number, y: number }[]} base corners as found, never changed here
 * @param {string} firstGrave
 * @param {number} angleDeg
 * @param {0 | 1} along
 * @param {(corners: any, axis: any) => Promise<any>} rowCandidates
 */
async function measureAxis(base, firstGrave, angleDeg, along, rowCandidates) {
  const oriented = startAtFirstGrave(base, firstGrave, angleDeg, along);
  // Unknown: the two ends of this axis, lower index first (as chooseRowEnds orders a quadrilateral).
  const ends = oriented.known
    ? { start: 3, end: 1 }
    : {
        start: Math.min((along + 1) % 4, (along + 3) % 4),
        end: Math.max((along + 1) % 4, (along + 3) % 4),
      };
  const measured = await measureSuggestedRow(oriented.corners, oriented.known, rowCandidates, ends);
  return { along, corners: oriented.corners, known: oriented.known, ends, measured };
}

/**
 * Measures a suggested row before any count is known. A row that is not deep (its longer side at
 * most DEEP_ROW_MAX_RATIO times the shorter) is measured along both axes, so the count (typed
 * later, or from the AI) can choose one; the rule's own axis is measured the same way. A row
 * that is clearly oblong is measured along the rule's axis only, as before.
 *
 * `rowCandidates(corners, axis)` is the editor's divider detection. Two calls at most. The result
 * is kept on the item and chosen from in chooseSuggestedRow, which is synchronous.
 *
 * @param {{ x: number, y: number }[]} baseCorners corners as found (the start is not applied)
 * @param {string} firstGrave
 * @param {number} angleDeg
 * @param {(corners: any, axis: any) => Promise<any>} rowCandidates
 * @returns {Promise<{ baseCorners: any, dual: boolean, today: 0 | 1,
 *   plans: Partial<Record<0 | 1, any>> }>}
 */
export async function measureRowPlans(baseCorners, firstGrave, angleDeg, rowCandidates) {
  const base = baseCorners.map(copy);
  const { ratio } = rowAspect(base);
  const dual = ratio <= DEEP_ROW_MAX_RATIO;
  const today = alongPairOf(base, angleDeg);
  const plans = {};
  const axes = dual ? [0, 1] : [today];
  for (const along of axes) {
    plans[along] = await measureAxis(base, firstGrave, angleDeg, along, rowCandidates);
  }
  return { baseCorners: base, dual, today, plans };
}

/**
 * Chooses the axis of a measured row and the start from the count: the typed count, else the
 * AI's. Synchronous, so typing a count only re-reads the stored measurements.
 *
 * - Not deep, or a count of 1: the rule's axis, as before (`counted` false).
 * - No count: the rule's axis, with the start unknown (`counted` true, `forceUnknown`).
 * - A count of 2 or more: the one axis whose divider count equals it. If both do, the axis the
 *   first grave fits, else the longer one. If neither does, the rule's axis with the start unknown.
 *
 * Reasons and widths follow the chosen axis' own measurement. A stored start is `ends` exactly:
 * the known start (3 and 1) or, when unknown and counted, the two ends of the chosen axis with
 * `endsManual` (the shape would otherwise pick the short sides again).
 *
 * @param {Awaited<ReturnType<typeof measureRowPlans>>} measured
 * @param {number | null} count the typed count, else the AI's count, else null
 * @returns {{ axis: 0 | 1, corners: { x: number, y: number }[], startKnown: boolean,
 *   ends: { start: number, end: number }, endsManual: boolean, dividerCount: number | null,
 *   measured: any }}
 */
export function chooseSuggestedRow(measured, count) {
  const { plans, dual, today, baseCorners } = measured;
  let axis = today;
  let counted = false;
  let forceUnknown = false;
  if (dual && count === null) {
    counted = true;
    forceUnknown = true;
  } else if (dual && count >= 2) {
    counted = true;
    const options = [0, 1].map((a) => ({
      along: a,
      dividerCount: plans[a].measured.dividerCount,
      fits: plans[a].known,
      length: lengthAlong(baseCorners, a),
    }));
    const matches = options.filter((o) => o.dividerCount === count);
    if (matches.length === 1) axis = matches[0].along;
    else if (matches.length === 2) {
      const fitting = matches.filter((o) => o.fits);
      const pick =
        fitting.length === 1
          ? fitting[0]
          : matches[0].length === matches[1].length
            ? matches.find((o) => o.along === today)
            : matches.reduce((best, o) => (o.length > best.length ? o : best));
      axis = pick.along;
    } else {
      forceUnknown = true;
    }
  }
  const plan = plans[axis];
  const startKnown = plan.known && !forceUnknown;
  return {
    axis,
    corners: plan.corners,
    startKnown,
    ends: plan.ends,
    endsManual: startKnown || counted,
    dividerCount: plan.measured.dividerCount,
    measured: plan.measured,
  };
}

/**
 * Grave widths of a measured row for `count` graves, in stored order (from the row's start),
 * as detectGravesForRow stores them: four decimals, same unit as manual widths.
 *
 * @param {{ cands: any[] | null, outW: number, reversed: boolean }} measured from measureSuggestedRow
 * @param {number} count
 * @returns {string[]} empty when there are no dividers
 */
export function suggestionWidths(measured, count) {
  if (!count || !measured.cands) return [];
  const { lines } = fitGraveRow(measured.cands, measured.outW, count);
  return widthsFromLines(lines, measured.outW, count, measured.reversed).map((w) => w.toFixed(4));
}

/**
 * One undoable command that adds every accepted row. Line numbers come from allocateLineNumber,
 * and rows in the same batch take the next free number, so they never share a number or an id.
 * Each row gets its grave count and widths; when its start is known it also gets start 3, end 1
 * and `data-ends="manual"`. Existing elements are not changed.
 *
 * `rows`: `{ section, label, corners, graveCount, widths, startKnown }`, where `corners` are the
 * start-oriented corners from startAtFirstGrave, and `widths` are strings or numbers.
 *
 * @param {any} doc
 * @param {{ section: string, label?: string | null, corners: { x: number, y: number }[],
 *   graveCount?: number | null, widths?: (string | number)[], startKnown?: boolean }[]} rows
 * @returns {{ label: string, ids: string[], do: (doc: any) => void, undo: (doc: any) => void }}
 */
export function createSuggestedRowsCommand(doc, rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('at least one row is needed');
  const planned = new Map();
  const pickedIds = new Set();
  const items = rows.map((row) => {
    if (!row.section) throw new Error('section is required');
    const label = row.label ?? '';
    const used = planned.get(row.section) ?? new Set();
    let line = allocateLineNumber(doc, row.section, label);
    while (used.has(line)) line += 1;
    used.add(line);
    planned.set(row.section, used);

    // createRowCommand picks the id once, when the command is made (newElementId), so redo
    // gives the same id. The rows of one batch are not in the document yet, so the id is
    // also checked against the ids already picked in this batch.
    let command;
    do {
      command = createRowCommand(doc, {
        section: row.section,
        line,
        lineLabel: label,
        points: row.corners,
      });
    } while (pickedIds.has(command.id));
    pickedIds.add(command.id);
    const attrs = {};
    if (Number.isInteger(row.graveCount) && row.graveCount >= 1) {
      attrs['data-grave-count'] = String(row.graveCount);
    }
    if (row.widths && row.widths.length > 0) {
      attrs['data-grave-widths'] = row.widths.map(String).join(',');
    }
    // The ends the row was measured along, when given; otherwise the ones its start implies.
    const { ends } = suggestedRowDirection(row.corners, row.startKnown, row.ends ?? null);
    attrs['data-start'] = String(ends.start);
    attrs['data-end'] = String(ends.end);
    if (row.endsManual ?? row.startKnown !== false) attrs['data-ends'] = 'manual';
    return { command, id: command.id, attrs };
  });

  return {
    label: 'Add suggested rows',
    ids: items.map((item) => item.id),
    do(target) {
      for (const item of items) {
        item.command.do(target);
        const node = resolve(target, item.id);
        if (!node) throw new Error(`row not found: ${item.id}`);
        for (const [name, value] of Object.entries(item.attrs)) node.setAttribute(name, value);
      }
    },
    undo(target) {
      for (const item of [...items].reverse()) item.command.undo(target);
    },
  };
}

/**
 * Tolerance for the corner finder, in background pixels: a corner may move this far from the
 * rough outline and still be used. It grows with the row's thickness, between 6 and 15 px.
 *
 * @param {number} thicknessBg the row's shorter side, in background pixels
 */
export function cornerToleranceBg(thicknessBg) {
  return Math.max(6, Math.min(15, 0.2 * thicknessBg));
}

/**
 * Which outline a suggested row starts with. The rough quad, from the server's rectangle and
 * angle, is the default: a measurement against hand-drawn rows showed its edges about 3 map units
 * from the drawn ones, while the corner finder was often off. The corner finder's corners are
 * used only when it is confident and each of its corners is within the tolerance of the rough
 * quad's corner in the same place (the best of the four cyclic starts of the rough quad). If
 * not, the rough quad is kept and the row is marked for checking.
 *
 * @param {{ rough: { x: number, y: number }[], found: { corners: { x: number, y: number }[] | null,
 *   confident: boolean } | null, scale?: number }} input
 *   rough and found in map units; scale is map units per background pixel
 * @returns {{ corners: { x: number, y: number }[], cornerConfident: boolean }}
 */
export function chooseOutline({ rough, found, scale = 1 }) {
  const copy = rough.map((p) => ({ x: p.x, y: p.y }));
  if (!found?.confident || !Array.isArray(found.corners) || found.corners.length !== 4) {
    return { corners: copy, cornerConfident: false };
  }
  const sides = rough.map((p, i) =>
    Math.hypot(rough[(i + 1) % 4].x - p.x, rough[(i + 1) % 4].y - p.y),
  );
  const thicknessBg = Math.min(...sides) / scale;
  const toleranceMap = cornerToleranceBg(thicknessBg) * scale;
  let worst = Infinity;
  for (let shift = 0; shift < 4; shift += 1) {
    let most = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = found.corners[i];
      const b = rough[(i + shift) % 4];
      most = Math.max(most, Math.hypot(a.x - b.x, a.y - b.y));
    }
    worst = Math.min(worst, most);
  }
  if (!(worst <= toleranceMap)) return { corners: copy, cornerConfident: false };
  return {
    corners: found.corners.map((p) => ({ x: p.x, y: p.y })),
    cornerConfident: true,
  };
}
