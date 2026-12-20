/**
 * Snapping for the editor. Pure geometry.
 *
 * Priority: a vertex within the radius wins, then the nearest point on an
 * edge within the radius, then the grid (when enabled). The radius is given in
 * screen pixels and converted to vector units at the current zoom, so snapping
 * feels the same at every zoom level.
 */

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ a: Point, b: Point }} Segment
 * @typedef {{
 *   vertices?: boolean, edges?: boolean, grid?: boolean,
 *   gridSize?: number, radiusPx?: number
 * }} SnapOptions
 */

export const DEFAULT_SNAP_RADIUS_PX = 8;

/**
 * Closest point to `p` on segment `a`–`b`.
 * @param {Point} p
 * @param {Point} a
 * @param {Point} b
 * @returns {Point}
 */
export function closestPointOnSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return { x: a.x, y: a.y };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/**
 * @param {Point} p
 * @param {number} size grid step in vector units
 * @returns {Point}
 */
export function snapToGrid(p, size) {
  return { x: Math.round(p.x / size) * size, y: Math.round(p.y / size) * size };
}

/**
 * @param {Point} p cursor position in vector units
 * @param {{ zoom: number, vertices?: Point[], segments?: Segment[] }} scene
 * @param {SnapOptions} options
 * @returns {{ x: number, y: number, kind: 'vertex' | 'edge' | 'grid' | null }}
 */
export function snapPoint(p, { zoom, vertices = [], segments = [] }, options = {}) {
  const {
    vertices: useVertices = true,
    edges: useEdges = true,
    grid: useGrid = false,
    gridSize = 1,
    radiusPx = DEFAULT_SNAP_RADIUS_PX,
  } = options;
  const radius = radiusPx / zoom;

  if (useVertices) {
    let best = null;
    let bestDist = radius;
    for (const v of vertices) {
      const d = Math.hypot(v.x - p.x, v.y - p.y);
      if (d <= bestDist) {
        bestDist = d;
        best = v;
      }
    }
    if (best) return { x: best.x, y: best.y, kind: 'vertex' };
  }

  if (useEdges) {
    let best = null;
    let bestDist = radius;
    for (const seg of segments) {
      const c = closestPointOnSegment(p, seg.a, seg.b);
      const d = Math.hypot(c.x - p.x, c.y - p.y);
      if (d <= bestDist) {
        bestDist = d;
        best = c;
      }
    }
    if (best) return { x: best.x, y: best.y, kind: 'edge' };
  }

  if (useGrid && gridSize > 0) {
    const g = snapToGrid(p, gridSize);
    return { x: g.x, y: g.y, kind: 'grid' };
  }

  return { x: p.x, y: p.y, kind: null };
}

/**
 * The point nearest to `p` among `candidates`, when it lies within `radiusPx`
 * screen pixels at this zoom. Used to make road center points magnet onto
 * each other so two roads can join.
 *
 * @param {{ x: number, y: number }} p
 * @param {{ x: number, y: number }[]} candidates
 * @param {{ zoom: number, radiusPx?: number }} options
 * @returns {{ x: number, y: number } | null}
 */
export function nearestPointWithin(p, candidates, { zoom, radiusPx = DEFAULT_SNAP_RADIUS_PX }) {
  const radius = radiusPx / zoom;
  let best = null;
  let bestDist = radius;
  for (const c of candidates) {
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    if (d <= bestDist) {
      bestDist = d;
      best = { x: c.x, y: c.y };
    }
  }
  return best;
}
