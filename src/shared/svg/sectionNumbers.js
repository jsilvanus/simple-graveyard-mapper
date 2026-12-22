import { pointInPolygon } from './geometry.js';

// Section numbers for the simple map: the pole of inaccessibility of a section
// and the font size that fits a number inside it. Shared by the admin preview
// and the public map, so both place the numbers the same way. Pure functions.

/**
 * Signed distance from `point` to the polygon edge: positive inside, negative
 * outside.
 * @param {{x:number,y:number}} point
 * @param {{x:number,y:number}[]} points
 * @returns {number}
 */
function signedEdgeDistance(point, points) {
  let minSq = Infinity;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j];
    const b = points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
    const px = a.x + t * dx - point.x;
    const py = a.y + t * dy - point.y;
    minSq = Math.min(minSq, px * px + py * py);
  }
  const inside = pointInPolygon(point, points);
  return (inside ? 1 : -1) * Math.sqrt(minSq);
}

/**
 * Pole of inaccessibility: the point inside a (possibly irregular or concave)
 * polygon that is farthest from its edges. Returns the point and that inscribed
 * radius, so a label centred there with a radius no larger than `radius` stays
 * inside the shape.
 * @param {{x:number,y:number}[]} points
 * @param {number} [precision]
 * @returns {{x:number,y:number,radius:number} | null}
 */
export function polygonPole(points, precision = 0.5) {
  if (points.length < 3) return null;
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
  const width = maxX - minX;
  const height = maxY - minY;
  const cellSize = Math.min(width, height);
  if (!(cellSize > 0)) return null;

  const makeCell = (x, y, h) => {
    const d = signedEdgeDistance({ x, y }, points);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };
  let h = cellSize / 2;
  const cells = [];
  for (let x = minX; x < maxX; x += cellSize) {
    for (let y = minY; y < maxY; y += cellSize) cells.push(makeCell(x + h, y + h, h));
  }
  const centroid = {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
  let best = makeCell(centroid.x, centroid.y, 0);
  const box = makeCell((minX + maxX) / 2, (minY + maxY) / 2, 0);
  if (box.d > best.d) best = box;

  // Bounded refinement: stop when no remaining cell can beat the best by `precision`.
  for (let guard = 0; cells.length > 0 && guard < 4000; guard++) {
    cells.sort((a, b) => b.max - a.max);
    const cell = cells.shift();
    if (cell.d > best.d) best = cell;
    if (cell.max - best.d <= precision) continue;
    h = cell.h / 2;
    cells.push(
      makeCell(cell.x - h, cell.y - h, h),
      makeCell(cell.x + h, cell.y - h, h),
      makeCell(cell.x - h, cell.y + h, h),
      makeCell(cell.x + h, cell.y + h, h),
    );
  }
  return { x: best.x, y: best.y, radius: best.d };
}

/**
 * Largest font size at which `text` fits inside a circle of `radius`,
 * capped at `maxFont`. Glyphs are approximated as 0.6 em wide, 0.72 em tall.
 * @param {string} text
 * @param {number} radius
 * @param {number} maxFont
 * @returns {number}
 */
export function fitSectionFontSize(text, radius, maxFont) {
  const n = Math.max(1, text.length);
  const halfWidth = 0.3 * n;
  const halfHeight = 0.36;
  const fit = (0.9 * radius) / Math.sqrt(halfWidth * halfWidth + halfHeight * halfHeight);
  return Math.max(0, Math.min(fit, maxFont));
}
