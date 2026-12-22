/**
 * Which edges of a row are its start and end (the "numbered ends").
 *
 * Shared by the editor, the layout, the repair step and the public map, so
 * that they always agree. Edge `i` runs from point `i` to point `i + 1`.
 */

function edgeVec(points, i) {
  const a = points[i];
  const b = points[(i + 1) % points.length];
  return { x: b.x - a.x, y: b.y - a.y };
}

function edgeLen(points, i) {
  const v = edgeVec(points, i);
  return Math.hypot(v.x, v.y);
}

function edgeMid(points, i) {
  const a = points[i];
  const b = points[(i + 1) % points.length];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function signedArea(points) {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** Outward unit normal of edge i for a polygon of either orientation. */
function outwardNormal(points, i) {
  const v = edgeVec(points, i);
  const l = Math.hypot(v.x, v.y) || 1;
  const orient = signedArea(points) >= 0 ? 1 : -1;
  return { x: (orient * v.y) / l, y: (orient * -v.x) / l };
}

/**
 * Unit vector of the row's long direction: the second moment of the perimeter.
 * Short and duplicate edges carry almost no weight, so they cannot turn it.
 * Points at x ≈ 0 are signed with y, so the result is stable.
 */
export function rowAxis(points) {
  const n = points.length;
  const lens = [];
  let total = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const l = edgeLen(points, i);
    lens.push(l);
    const m = edgeMid(points, i);
    total += l;
    cx += l * m.x;
    cy += l * m.y;
  }
  if (total <= 0) return { x: 1, y: 0 };
  cx /= total;
  cy /= total;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let i = 0; i < n; i++) {
    const l = lens[i];
    const m = edgeMid(points, i);
    const v = edgeVec(points, i);
    const dx = m.x - cx;
    const dy = m.y - cy;
    xx += l * (dx * dx + (v.x * v.x) / 12);
    yy += l * (dy * dy + (v.y * v.y) / 12);
    xy += l * (dx * dy + (v.x * v.y) / 12);
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  let x = Math.cos(angle);
  let y = Math.sin(angle);
  if (Math.abs(x) <= 1e-9) {
    if (y < 0) y = -y;
  } else if (x < 0) {
    x = -x;
    y = -y;
  }
  return { x, y };
}

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** True when i lies in [from, to) going forward around n points. */
function inCyclicRange(i, from, to, n) {
  const span = (to - from + n) % n;
  const offset = (i - from + n) % n;
  return span !== 0 && offset < span;
}

/**
 * A row with extra points along its sides is really four-sided. Finds its four
 * corners and the side each edge belongs to. Returns null when the points do
 * not lie on four straight sides.
 *
 * @returns {{ corners: number[], side: number[] } | null}
 */
export function fourSides(points) {
  const n = points.length;
  if (n < 4) return null;
  if (n === 4) return { corners: [0, 1, 2, 3], side: [0, 1, 2, 3] };
  const u = rowAxis(points);
  const v = { x: -u.y, y: u.x };
  const extent = (dir) => {
    const values = points.map((p) => p.x * dir.x + p.y * dir.y);
    return Math.max(...values) - Math.min(...values);
  };
  const tol = Math.max(0.02, 0.01 * Math.min(extent(u), extent(v)));

  const alive = [...Array(n).keys()];
  while (alive.length > 4) {
    let best = -1;
    let bestDistance = Infinity;
    for (let k = 0; k < alive.length; k++) {
      const a = points[alive[(k - 1 + alive.length) % alive.length]];
      const p = points[alive[k]];
      const b = points[alive[(k + 1) % alive.length]];
      const distance = distanceToSegment(p, a, b);
      if (distance < bestDistance) {
        best = k;
        bestDistance = distance;
      }
    }
    if (bestDistance > tol) return null;
    alive.splice(best, 1);
  }

  // Side k runs from corner k to corner k+1. Edge i belongs to the side whose
  // corner range contains it.
  const corners = alive;
  const side = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < corners.length; c++) {
      if (inCyclicRange(i, corners[c], corners[(c + 1) % corners.length], n)) {
        side[i] = c;
        break;
      }
    }
  }
  // Every vertex that was removed must lie within tol of the side it belongs to.
  for (let j = 0; j < n; j++) {
    if (corners.includes(j)) continue;
    const k = side[j];
    const a = points[corners[k]];
    const b = points[corners[(k + 1) % corners.length]];
    if (distanceToSegment(points[j], a, b) > tol) return null;
  }
  return { corners, side };
}

/**
 * The point where the row's axis meets the end that edge i belongs to.
 * With four sides it is the middle of the whole side; otherwise a smooth average
 * of the edge midpoints that face the same way as edge i.
 */
export function sideMidpoint(points, i) {
  const sides = fourSides(points);
  if (sides) {
    const k = sides.side[i];
    const a = points[sides.corners[k]];
    const b = points[sides.corners[(k + 1) % sides.corners.length]];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  const ni = outwardNormal(points, i);
  let wx = 0;
  let wy = 0;
  let total = 0;
  for (let j = 0; j < points.length; j++) {
    const nj = outwardNormal(points, j);
    const facing = Math.max(0, nj.x * ni.x + nj.y * ni.y) ** 8;
    const weight = edgeLen(points, j) * facing;
    const m = edgeMid(points, j);
    wx += weight * m.x;
    wy += weight * m.y;
    total += weight;
  }
  if (total <= 0) return edgeMid(points, i);
  return { x: wx / total, y: wy / total };
}

/** The shorter opposite pair of a quadrilateral, lower index first. */
function quadEnds(points) {
  const len0 = edgeLen(points, 0) + edgeLen(points, 2);
  const len1 = edgeLen(points, 1) + edgeLen(points, 3);
  return len0 <= len1 * (1 + 1e-9) ? { start: 0, end: 2 } : { start: 1, end: 3 };
}

/** The edge with the largest outward component along `dir` among `candidates`. */
function pickEdge(points, candidates, dir, sign, exclude) {
  let best = null;
  let bestC = -Infinity;
  let bestLen = -1;
  for (const i of candidates) {
    if (i === exclude) continue;
    const l = edgeLen(points, i);
    const nrm = outwardNormal(points, i);
    const c = l > 0 ? sign * (nrm.x * dir.x + nrm.y * dir.y) : 0;
    if (c >= 0.7071 && l > bestLen) {
      best = i;
      bestLen = l;
      bestC = c;
    }
  }
  if (best !== null) return best;
  // No edge faces the direction well enough: the edge facing it most.
  for (const i of candidates) {
    if (i === exclude) continue;
    const l = edgeLen(points, i);
    const nrm = outwardNormal(points, i);
    const c = l > 0 ? sign * (nrm.x * dir.x + nrm.y * dir.y) : 0;
    if (best === null || c > bestC) {
      best = i;
      bestC = c;
    }
  }
  return best;
}

/**
 * The ends from the shape alone. Depends only on the polygon, never on stored
 * data. Four points: the shorter opposite pair, lower index first. More points
 * that really form four sides: the same choice on the sides, then the longest
 * edge on each. Anything else: the edges facing along and against the axis.
 */
export function chooseRowEnds(points) {
  const n = points.length;
  if (n === 4) return quadEnds(points);
  if (n < 3) return { start: 0, end: Math.floor(n / 2) };
  const sides = fourSides(points);
  if (sides) {
    const picked = quadEnds(sides.corners.map((i) => points[i]));
    const longestOn = (sideIndex) => {
      let best = -1;
      for (let i = 0; i < n; i++) {
        if (sides.side[i] !== sideIndex) continue;
        if (best < 0 || edgeLen(points, i) > edgeLen(points, best)) best = i;
      }
      return best;
    };
    return orientRowEnds(points, { start: longestOn(picked.start), end: longestOn(picked.end) });
  }
  const u = rowAxis(points);
  const all = [...Array(n).keys()];
  const start = pickEdge(points, all, u, -1, -1);
  const end = pickEdge(points, all, u, 1, start);
  return { start, end: end ?? (start + Math.floor(n / 2)) % n };
}

/** Swap the ends if the walk from start to end goes against the row axis. */
export function orientRowEnds(points, ends) {
  const u = rowAxis(points);
  const s = sideMidpoint(points, ends.start);
  const e = sideMidpoint(points, ends.end);
  if ((e.x - s.x) * u.x + (e.y - s.y) * u.y < 0) {
    return { start: ends.end, end: ends.start };
  }
  return { start: ends.start, end: ends.end };
}

/**
 * Whether a stored pair can be used as it is: both integers in range and
 * different; with four sides, on opposite sides.
 */
export function isUsableRowEnds(points, start, end) {
  const n = points.length;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  if (start < 0 || end < 0 || start >= n || end >= n || start === end) return false;
  const sides = fourSides(points);
  if (sides) {
    const a = sides.side[start];
    const b = sides.side[end];
    return a !== b && Math.abs(a - b) === 2;
  }
  return true;
}

/**
 * The start and end used by layout. A usable stored pair always wins; geometry
 * is used only when nothing usable is stored.
 * @returns {{ start: number, end: number, source: 'numbering' | 'geometry' }}
 */
export function resolveRowEnds(points, start, end) {
  if (isUsableRowEnds(points, start, end)) return { start, end, source: 'numbering' };
  const ends = orientRowEnds(points, chooseRowEnds(points));
  return { ...ends, source: 'geometry' };
}

/**
 * The edge opposite edge `i`: on four sides the longest edge of the opposite
 * side; for four points the one two steps away; otherwise the edge that faces
 * away from it.
 */
export function oppositeEdge(points, i) {
  const n = points.length;
  if (n === 4) return (i + 2) % 4;
  const sides = fourSides(points);
  if (sides) {
    const opposite = (sides.side[i] + 2) % sides.corners.length;
    let best = -1;
    for (let j = 0; j < n; j++) {
      if (sides.side[j] !== opposite) continue;
      if (best < 0 || edgeLen(points, j) > edgeLen(points, best)) best = j;
    }
    return best;
  }
  const nrm = outwardNormal(points, i);
  const all = [...Array(n).keys()];
  return pickEdge(points, all, { x: -nrm.x, y: -nrm.y }, 1, i) ?? (i + Math.floor(n / 2)) % n;
}

/**
 * The start and end of a stored row: `data-start` / `data-end` read from the
 * element. A missing or non-integer value is `null`, never 0 (`Number(null)`
 * is 0, which would read as edge 0). Then as `resolveRowEnds`.
 *
 * @param {{ getAttribute(name: string): string | null } | null} element
 * @param {{ x: number, y: number }[]} points
 * @returns {{ start: number, end: number, source: 'numbering' | 'geometry' }}
 */
export function storedRowEnds(element, points) {
  return resolveRowEnds(
    points,
    storedIndexAttribute(element, 'data-start'),
    storedIndexAttribute(element, 'data-end'),
  );
}

function storedIndexAttribute(element, name) {
  const value = element?.getAttribute?.(name) ?? null;
  if (value === null || value.trim() === '') return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

/**
 * Whether the numbering from `ends.start` to `ends.end` runs "forward" across the
 * row: the walk from the start end's midpoint to the end end's midpoint, dotted
 * with the row axis `u` plus its 90 degree turn `v` (so a 45 degree reference
 * keeps all four directions of a four-sided row away from zero). A function of
 * the polygon and the pair only: swapping the pair always gives the other answer.
 *
 * @param {{ x: number, y: number }[]} points
 * @param {{ start: number, end: number }} ends
 * @returns {boolean}
 */
export function runsForward(points, ends) {
  const from = sideMidpoint(points, ends.start);
  const to = sideMidpoint(points, ends.end);
  const d = { x: to.x - from.x, y: to.y - from.y };
  const u = rowAxis(points);
  const v = { x: -u.y, y: u.x };
  return d.x * u.x + d.y * u.y + (d.x * v.x + d.y * v.y) >= 0;
}
