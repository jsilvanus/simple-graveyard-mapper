/**
 * Joins the rows that several overlapping crops report for the same grave row.
 * Pure: no I/O, so every rule is tested directly.
 *
 * A row is a convex quadrilateral (four corners). Its tilt is the mean direction of its two
 * long sides and its thickness the thinner of the mean short side and the distance between the
 * long sides. Two sightings are the same row when their tilts differ by at most 10 degrees, they
 * share enough of the smaller quad (convex polygon intersection), and the centre of one lies on
 * the line through the centre of the other, within half the thinner row. The last test is always
 * applied: it keeps apart two parallel rows that share a long side.
 */

/** Share of the smaller quad that two quads must have in common to be one row. */
const SAME_ROW_SHARE = 0.6;
/** Share of a cut-off piece inside another sighting that makes it a part of that row. */
const INSIDE_SHARE = 0.8;
/** Share needed when both sightings are cut off by their crop, whose quads are partial. */
const SAME_ROW_SHARE_CUT_OFF = 0.1;
const SAME_ROW_ANGLE_DEG = 10;
const CERTAINTY_RANK = { low: 0, medium: 1, high: 2 };

/**
 * @typedef {[number, number]} Point
 * @typedef {[Point, Point, Point, Point]} Quad
 * @typedef {{
 *   corners: [number, number][],
 *   graves: number | null,
 *   label: string | null,
 *   number_low: number | null,
 *   number_high: number | null,
 *   first_grave: string,
 *   certainty: string,
 *   cut_off: boolean,
 * }} CropRow
 * @typedef {{
 *   id: string,
 *   corners: [number, number][],
 *   angle_deg: number,
 *   graves: number | null,
 *   label: string | null,
 *   number_low: number | null,
 *   number_high: number | null,
 *   first_grave: string,
 *   certainty: string,
 *   cut_off: boolean,
 * }} Suggestion
 * @typedef {{ crop: number, row: CropRow, quad: Quad, crops?: number[],
 *   perGrave?: number[] }} Item
 */

const dist = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]);
const centreOf = (quad) => [
  (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4,
  (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4,
];

/** Signed shoelace area. */
function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    sum += x0 * y1 - x1 * y0;
  }
  return sum / 2;
}

const areaOf = (quad) => Math.abs(signedArea(quad));

/**
 * The pair of opposite sides that run along the row. Pair 0 is edges 0 and 2 and pair 1 is
 * edges 1 and 3; the longer pair wins.
 *
 * @param {Quad} quad
 */
function longPair(quad) {
  const e = [0, 1, 2, 3].map((i) => dist(quad[i], quad[(i + 1) % 4]));
  return e[0] + e[2] >= e[1] + e[3] ? 0 : 1;
}

/**
 * Tilt of a row from horizontal, clockwise positive, in -90..90: the mean direction of its two
 * long sides, as a line (89 and -89 are 2 degrees apart).
 *
 * @param {Quad} quad
 */
export function angleOfQuad(quad) {
  const pair = longPair(quad);
  const a = pair;
  const b = (pair + 2) % 4;
  // Edge a runs from corner a to a+1; edge b runs the opposite way round, so flip it.
  const va = [quad[(a + 1) % 4][0] - quad[a][0], quad[(a + 1) % 4][1] - quad[a][1]];
  const vb = [quad[(b + 1) % 4][0] - quad[b][0], quad[(b + 1) % 4][1] - quad[b][1]];
  const sign = va[0] * vb[0] + va[1] * vb[1] < 0 ? -1 : 1;
  const dx = va[0] + sign * vb[0];
  const dy = va[1] + sign * vb[1];
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  if (deg <= -90) deg += 180;
  return deg;
}

/**
 * Thickness of a row: the thinner of the mean short side and the distance between the long sides.
 *
 * @param {Quad} quad
 */
export function thicknessOfQuad(quad) {
  const pair = longPair(quad);
  const shortPairLen =
    [0, 1, 2, 3]
      .filter((i) => i % 2 !== pair)
      .reduce((sum, i) => sum + dist(quad[i], quad[(i + 1) % 4]), 0) / 2;
  const longPairLen =
    [0, 1, 2, 3]
      .filter((i) => i % 2 === pair)
      .reduce((sum, i) => sum + dist(quad[i], quad[(i + 1) % 4]), 0) / 2;
  return Math.min(shortPairLen, longPairLen > 0 ? areaOf(quad) / longPairLen : 0);
}

/**
 * Intersection of two convex quads, by Sutherland-Hodgman clipping of one by the other.
 *
 * @param {Point[]} subject @param {Point[]} clip
 * @returns {number} area
 */
function intersectionArea(subject, clip) {
  const clockwise = signedArea(clip) < 0;
  const window = clockwise ? [...clip].reverse() : clip;
  let output = subject.map((p) => [p[0], p[1]]);
  for (let i = 0; i < window.length && output.length > 0; i += 1) {
    const a = window[i];
    const b = window[(i + 1) % window.length];
    const inside = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0;
    const input = output;
    output = [];
    for (let j = 0; j < input.length; j += 1) {
      const cur = input[j];
      const prev = input[(j + input.length - 1) % input.length];
      const curIn = inside(cur);
      const prevIn = inside(prev);
      if (curIn !== prevIn) {
        const dx = cur[0] - prev[0];
        const dy = cur[1] - prev[1];
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const denom = ex * dy - ey * dx;
        const t = denom === 0 ? 0 : (ex * (a[1] - prev[1]) - ey * (a[0] - prev[0])) / denom;
        output.push([prev[0] + t * dx, prev[1] + t * dy]);
      }
      if (curIn) output.push(cur);
    }
  }
  return output.length >= 3 ? areaOf(output) : 0;
}

/** Angle difference on a line: 170 and -10 differ by 0. */
function angleGap(a, b) {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

/**
 * Mean of two angles on a line, where 89 and -89 are 2 degrees apart.
 *
 * @param {number} a @param {number} b degrees
 */
function meanAxialAngle(a, b) {
  let other = b;
  if (other - a > 90) other -= 180;
  else if (other - a < -90) other += 180;
  return (a + other) / 2;
}

/**
 * Whether the centre of b lies on the line through the centre of a, along the mean tilt of the
 * two rows, within half the thinner of the two rows.
 *
 * @param {Item} a @param {Item} b
 */
function collinear(a, b) {
  const theta = (meanAxialAngle(angleOfQuad(a.quad), angleOfQuad(b.quad)) * Math.PI) / 180;
  const [ax, ay] = centreOf(a.quad);
  const [bx, by] = centreOf(b.quad);
  const across = Math.abs(-(bx - ax) * Math.sin(theta) + (by - ay) * Math.cos(theta));
  const thinner = Math.min(thicknessOfQuad(a.quad), thicknessOfQuad(b.quad));
  return across <= thinner / 2;
}

/**
 * Whether two items from different crops are the same row.
 *
 * @param {Item} a @param {Item} b
 */
function sameRow(a, b) {
  const seen = new Set(a.crops ?? [a.crop]);
  if ((b.crops ?? [b.crop]).some((n) => seen.has(n))) return false;
  // A short cut-off piece may be wider than long, so its tilt says nothing: a piece that lies
  // almost wholly inside another sighting is part of it.
  const small = areaOf(a.quad) <= areaOf(b.quad) ? a : b;
  const large = small === a ? b : a;
  if (
    small.row.cut_off &&
    areaOf(small.quad) < areaOf(large.quad) / 2 &&
    intersectionArea(a.quad, b.quad) >= INSIDE_SHARE * areaOf(small.quad)
  ) {
    return true;
  }
  if (angleGap(angleOfQuad(a.quad), angleOfQuad(b.quad)) > SAME_ROW_ANGLE_DEG) return false;
  const bothCutOff = a.row.cut_off && b.row.cut_off;
  const share = intersectionArea(a.quad, b.quad) / Math.min(areaOf(a.quad), areaOf(b.quad));
  if (!(share >= (bothCutOff ? SAME_ROW_SHARE_CUT_OFF : SAME_ROW_SHARE))) return false;
  return collinear(a, b);
}

/**
 * Keeps the better of two sightings of one row: a row that is not cut off wins, then the higher
 * certainty, then the larger quad. The winner keeps the label of the other sighting when it has
 * none: a label printed in one image is the row's label even when the other image misses it.
 *
 * @param {Item} a @param {Item} b
 */
function better(a, b) {
  const winner = pickBetter(a, b);
  const other = winner === a ? b : a;
  const crops = [...(a.crops ?? [a.crop]), ...(b.crops ?? [b.crop])];
  if (winner.row.label !== null || other.row.label === null) return { ...winner, crops };
  return { ...winner, crops, row: { ...winner.row, label: other.row.label } };
}

/** @param {Item} a @param {Item} b */
function pickBetter(a, b) {
  if (a.row.cut_off !== b.row.cut_off) return a.row.cut_off ? b : a;
  const rank = CERTAINTY_RANK[b.row.certainty] - CERTAINTY_RANK[a.row.certainty];
  if (rank !== 0) return rank > 0 ? b : a;
  return areaOf(b.quad) > areaOf(a.quad) ? b : a;
}

/** Length of a row: the mean of its two long sides. */
function lengthOfQuad(quad) {
  const pair = longPair(quad);
  return (dist(quad[pair], quad[pair + 1]) + dist(quad[pair + 2], quad[(pair + 3) % 4])) / 2;
}

/** The pixels one grave takes in each sighting of a row that has a count. */
function perGraveOf(item) {
  if (item.perGrave) return item.perGrave;
  return item.row.graves ? [lengthOfQuad(item.quad) / item.row.graves] : [];
}

/**
 * The count of a joined row, from the printed numbers its pieces saw: null when they are
 * unknown, or when the count does not fit the joined length.
 */
function countFromNumbers(low, high, length, perGrave) {
  if (low === null || high === null) return null;
  const count = high - low + 1;
  if (count < 1 || count > 200) return null;
  if (perGrave.length === 0) return count;
  const expected = length / (perGrave.reduce((sum, v) => sum + v, 0) / perGrave.length);
  return Math.abs(count - expected) <= Math.max(2, expected * 0.2) ? count : null;
}

/**
 * Joins two cut-off sightings of one row into one row that is still cut off. The joined quad
 * keeps the far end edge of each piece as it is, so it follows the lean of both pieces: its
 * two ends are the end edges of the outer pieces, and its long sides join their outer corners.
 * Its count comes from the printed numbers when they fit the length, else it is null.
 *
 * @param {Item} a @param {Item} b
 * @returns {Item}
 */
function join(a, b) {
  const theta = (meanAxialAngle(angleOfQuad(a.quad), angleOfQuad(b.quad)) * Math.PI) / 180;
  const u = [Math.cos(theta), Math.sin(theta)];
  // Order the two pieces along the row: first is the one whose centre lies lower on u.
  const along = (q) => centreOf(q)[0] * u[0] + centreOf(q)[1] * u[1];
  const [first, last] = along(a.quad) <= along(b.quad) ? [a, b] : [b, a];
  const projU = (p) => p[0] * u[0] + p[1] * u[1];
  const projV = (p) => -p[0] * u[1] + p[1] * u[0];
  // The first piece's two corners with the lowest projection on u, and the last piece's two with
  // the highest, each ordered across the row.
  const lowEnd = [...first.quad]
    .sort((p, q) => projU(p) - projU(q))
    .slice(0, 2)
    .sort((p, q) => projV(p) - projV(q));
  const highEnd = [...last.quad]
    .sort((p, q) => projU(q) - projU(p))
    .slice(0, 2)
    .sort((p, q) => projV(p) - projV(q));
  /** @type {Quad} */
  const quad = [lowEnd[0], lowEnd[1], highEnd[1], highEnd[0]];
  const lows = [a.row.number_low, b.row.number_low].filter((n) => n !== null);
  const highs = [a.row.number_high, b.row.number_high].filter((n) => n !== null);
  const certainty =
    CERTAINTY_RANK[a.row.certainty] <= CERTAINTY_RANK[b.row.certainty]
      ? a.row.certainty
      : b.row.certainty;
  const low = lows.length > 0 ? Math.min(...lows) : null;
  const high = highs.length > 0 ? Math.max(...highs) : null;
  const perGrave = [...perGraveOf(a), ...perGraveOf(b)];
  return {
    crop: a.crop,
    crops: [...(a.crops ?? [a.crop]), ...(b.crops ?? [b.crop])],
    perGrave,
    quad: /** @type {Quad} */ (quad.map((p) => [p[0], p[1]])),
    row: {
      ...a.row,
      corners: quad.map((p) => [p[0], p[1]]),
      graves: countFromNumbers(low, high, lengthOfQuad(quad), perGrave),
      label: a.row.label ?? b.row.label,
      number_low: low,
      number_high: high,
      first_grave: a.row.first_grave === b.row.first_grave ? a.row.first_grave : 'unknown',
      certainty,
      cut_off: true,
      parts: true,
    },
  };
}

/**
 * Moves a row from crop pixels to background pixels.
 *
 * @param {CropRow} row
 * @param {{ x: number, y: number }} crop
 * @param {number} index
 * @returns {Item}
 */
function toBackground(row, crop, index) {
  const corners = row.corners.map(([x, y]) => [x + crop.x, y + crop.y]);
  return {
    crop: index,
    quad: /** @type {Quad} */ (corners),
    row: { ...row, corners },
  };
}

/**
 * Merges the rows of all crops into suggestions, sorted top to bottom and then left to right. A
 * join gives graves null, since the count of a cut-off row is not known.
 *
 * @param {{ crop: { x: number, y: number }, rows: CropRow[] }[]} results one entry per crop, in crop order
 * @returns {Suggestion[]}
 */
export function mergeCropResults(results, { joinCut = true } = {}) {
  /** @type {Item[]} */
  const kept = [];
  results.forEach((result, index) => {
    // A find image only shows where the rows are; its rows are never suggestions.
    if (result.kind === 'find') return;
    for (const row of result.rows) {
      let item = toBackground(row, result.crop, index);
      // A piece can bridge two that did not touch each other, so go on until nothing fits.
      for (;;) {
        const at = kept.findIndex((other) => sameRow(other, item));
        if (at === -1) break;
        const other = kept[at];
        // Two cut pieces are joined only once the run has no more images to make (joinCut).
        if (!joinCut && other.row.cut_off && item.row.cut_off) break;
        kept.splice(at, 1);
        item = other.row.cut_off && item.row.cut_off ? join(other, item) : better(other, item);
      }
      kept.push(item);
    }
  });

  const sorted = kept
    .map((item) => item.row)
    .map((row) => ({ row, centre: centreOf(row.corners) }))
    .sort((a, b) => {
      if (a.centre[1] !== b.centre[1]) return a.centre[1] - b.centre[1];
      return a.centre[0] - b.centre[0];
    });

  return sorted.map(({ row }, i) => ({
    id: `r${i + 1}`,
    corners: row.corners.map(([x, y]) => [round1(x), round1(y)]),
    angle_deg: round1(angleOfQuad(/** @type {Quad} */ (row.corners))),
    graves: row.graves,
    label: row.label,
    number_low: row.number_low,
    number_high: row.number_high,
    first_grave: row.first_grave,
    certainty: row.certainty,
    cut_off: row.cut_off,
    ...(row.parts ? { parts: true } : {}),
  }));
}

/**
 * Keeps the suggestions whose centre lies inside a section's box, widened by a margin.
 * A row centred further out than the margin is dropped.
 *
 * @param {Suggestion[]} suggestions
 * @param {{ x: number, y: number, width: number, height: number }} rect background pixels
 * @param {number} [margin]
 */
export function keepInSection(suggestions, rect, margin = 60) {
  return suggestions.filter(({ corners }) => {
    const [cx, cy] = centreOf(corners);
    return (
      cx >= rect.x - margin &&
      cx <= rect.x + rect.width + margin &&
      cy >= rect.y - margin &&
      cy <= rect.y + rect.height + margin
    );
  });
}

const round1 = (value) => Math.round(value * 10) / 10;
