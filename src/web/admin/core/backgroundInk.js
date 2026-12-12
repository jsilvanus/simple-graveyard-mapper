/**
 * Background image analysis helpers for Snap-to-Ink and the Magic Wand row tool.
 * Pure pixel-buffer functions live here so they can be unit-tested in Node.js
 * without a browser DOM; browser tile/image sampling wraps these in editor.js.
 */

/**
 * Convert an RGBA ImageData buffer into a single-channel luminance array.
 * @param {Uint8ClampedArray | Uint8Array} rgba
 * @param {number} w
 * @param {number} h
 * @returns {Uint8Array}
 */
export function rgbaToGray(rgba, w, h) {
  const n = w * h;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    gray[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return gray;
}

  /**
   * Trace a road/pathway-like region around a seed click.
   * The result is an estimated centreline segment and asymmetric width profile.
   * It is intentionally conservative: values are proposals, never committed
   * automatically, and low-confidence estimates remain visibly uncertain.
   */
export function detectRoadFromPatch(gray, w, h, seedX, seedY) {
    const sx = Math.max(1, Math.min(w - 2, Math.round(seedX)));
    const sy = Math.max(1, Math.min(h - 2, Math.round(seedY)));
    const seedLum = gray[sy * w + sx];

    let sum = 0;
    for (let i = 0; i < gray.length; i++) sum += gray[i];
    const mean = sum / Math.max(1, gray.length);
    const tolerance = Math.max(14, Math.min(42, Math.abs(seedLum - mean) * 0.35 + 20));
    const visited = new Uint8Array(w * h);
    const queue = [sy * w + sx];
    const pixels = [];
    const maxArea = Math.floor(w * h * 0.55);
    visited[sy * w + sx] = 1;

    for (let head = 0; head < queue.length; head++) {
      const idx = queue[head];
      const x = idx % w;
      const y = (idx - x) / w;
      pixels.push(idx);
      if (pixels.length > maxArea) return null;
      if (x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2) continue;
      for (const ni of [idx - 1, idx + 1, idx - w, idx + w]) {
        if (visited[ni]) continue;
        if (Math.abs(gray[ni] - seedLum) <= tolerance) {
          visited[ni] = 1;
          queue.push(ni);
        }
      }
    }

    if (pixels.length < 100) return null;
    if (pixels.some((idx) => {
      const x = idx % w;
      const y = (idx - x) / w;
      return x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2;
    })) {
      // A region touching all patch edges is scenery, not a reliable isolated road.
      return null;
    }

    let mx = 0;
    let my = 0;
    for (const idx of pixels) {
      mx += idx % w;
      my += (idx - (idx % w)) / w;
    }
    mx /= pixels.length;
    my /= pixels.length;

    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (const idx of pixels) {
      const x = idx % w;
      const y = (idx - x) / w;
      const dx = x - mx;
      const dy = y - my;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const vx = -uy;
    const vy = ux;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const idx of pixels) {
      const x = idx % w;
      const y = (idx - x) / w;
      const dx = x - mx;
      const dy = y - my;
      const u = dx * ux + dy * uy;
      const v = dx * vx + dy * vy;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }

    const length = maxU - minU;
    const width = maxV - minV;
    if (length < 12 || width < 3) return null;

    const start = {
      x: mx + minU * ux + (minV + maxV) * 0.5 * vx,
      y: my + minU * uy + (minV + maxV) * 0.5 * vy,
    };
    const end = {
      x: mx + maxU * ux + (minV + maxV) * 0.5 * vx,
      y: my + maxU * uy + (minV + maxV) * 0.5 * vy,
    };
    const left = Math.max(1, width / 2);
    const right = Math.max(1, width / 2);
    const areaRatio = pixels.length / (length * width);
    const confidence = Math.max(
      0.2,
      Math.min(0.95, 0.45 + (areaRatio > 0.35 ? 0.35 : areaRatio)),
    );

    return {
      points: [start, end],
      profile: [
        { x: start.x, y: start.y, left, right, confidence, locked: false },
        { x: end.x, y: end.y, left, right, confidence, locked: false },
      ],
      left,
      right,
      confidence,
    };
  }

/**
 * Find the nearest dark ink corner or edge pixel within `maxRadiusPx` of `(cx, cy)`.
 * Prefers line intersections / corners over plain straight edges.
 *
 * @param {Uint8Array} gray
 * @param {number} w
 * @param {number} h
 * @param {number} cx
 * @param {number} cy
 * @param {{ maxRadiusPx?: number, inkThreshold?: number }} [opts]
 * @returns {{ x: number, y: number, kind: 'ink' } | null}
 */
export function findNearestInkSnap(gray, w, h, cx, cy, opts = {}) {
  const maxR = Math.max(2, Math.floor(opts.maxRadiusPx ?? 14));
  const thresh = opts.inkThreshold ?? 175;

  const x0 = Math.max(1, Math.floor(cx - maxR));
  const x1 = Math.min(w - 2, Math.ceil(cx + maxR));
  const y0 = Math.max(1, Math.floor(cy - maxR));
  const y1 = Math.min(h - 2, Math.ceil(cy + maxR));

  let bestCornerScore = -Infinity;
  let bestCorner = null;
  let bestEdgeDist = Infinity;
  let bestEdge = null;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > maxR) continue;
      const lum = gray[y * w + x];
      if (lum >= thresh) continue;

      // Check 4-neighborhood + diagonal ink support to detect line corners/intersections
      const hSupport =
        (gray[y * w + (x - 1)] < thresh ? 1 : 0) + (gray[y * w + (x + 1)] < thresh ? 1 : 0);
      const vSupport =
        (gray[(y - 1) * w + x] < thresh ? 1 : 0) + (gray[(y + 1) * w + x] < thresh ? 1 : 0);

      if (hSupport >= 1 && vSupport >= 1) {
        const darkness = (thresh - lum) / thresh;
        const score = darkness * 2.0 + (hSupport + vSupport) * 0.5 - dist * 0.22;
        if (score > bestCornerScore) {
          bestCornerScore = score;
          bestCorner = { x, y, kind: /** @type {const} */ ('ink') };
        }
      }

      if (dist < bestEdgeDist) {
        bestEdgeDist = dist;
        bestEdge = { x, y, kind: /** @type {const} */ ('ink') };
      }
    }
  }

  return bestCorner ?? bestEdge;
}

/**
 * Compute an adaptive ink mask (1 = dark ink, 0 = paper) using a quick histogram threshold.
 * @param {Uint8Array} gray
 * @returns {Uint8Array}
 */
function buildInkMask(gray) {
  let sum = 0;
  for (let i = 0; i < gray.length; i++) sum += gray[i];
  const mean = sum / Math.max(1, gray.length);
  // Paper is bright (~220-255); lines are dark. Use a safe threshold below paper mean.
  const thresh = Math.max(110, Math.min(200, mean - 22));
  const mask = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    mask[i] = gray[i] < thresh ? 1 : 0;
  }
  return mask;
}

/**
 * Flood-fill white (mask === 0) pixels starting from `(sx, sy)` inside `w x h`.
 * Returns null if the region hits the patch border or exceeds `maxArea`.
 */
function floodWhiteCell(mask, w, h, sx, sy, maxArea) {
  const startX = Math.max(1, Math.min(w - 2, Math.round(sx)));
  const startY = Math.max(1, Math.min(h - 2, Math.round(sy)));

  // If clicked right on a thin ink line, nudge to nearest white pixel within 4px
  let seedIdx = -1;
  if (mask[startY * w + startX] === 0) {
    seedIdx = startY * w + startX;
  } else {
    outer: for (let r = 1; r <= 4; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = startX + dx;
          const ny = startY + dy;
          if (nx > 0 && nx < w - 1 && ny > 0 && ny < h - 1 && mask[ny * w + nx] === 0) {
            seedIdx = ny * w + nx;
            break outer;
          }
        }
      }
    }
  }
  if (seedIdx < 0) return null;

  const visited = new Uint8Array(w * h);
  const queue = [seedIdx];
  visited[seedIdx] = 1;
  const pixels = [];
  let head = 0;
  let hitBorder = false;

  while (head < queue.length) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    pixels.push(idx);
    if (pixels.length > maxArea) return null;
    if (x === 0 || x === w - 1 || y === 0 || y === h - 1) {
      hitBorder = true;
      break;
    }
    const neighbors = [idx - 1, idx + 1, idx - w, idx + w];
    for (let k = 0; k < 4; k++) {
      const ni = neighbors[k];
      if (!visited[ni] && mask[ni] === 0) {
        visited[ni] = 1;
        queue.push(ni);
      }
    }
  }

  if (hitBorder || pixels.length < 25) return null;
  return pixels;
}

/**
 * Compute mean and principal axes (u, v) of a set of pixel indices.
 */
function cellStats(pixels, w) {
  let mx = 0;
  let my = 0;
  for (let i = 0; i < pixels.length; i++) {
    const idx = pixels[i];
    const x = idx % w;
    const y = (idx - x) / w;
    mx += x;
    my += y;
  }
  mx /= pixels.length;
  my /= pixels.length;

  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let i = 0; i < pixels.length; i++) {
    const idx = pixels[i];
    const dx = (idx % w) - mx;
    const dy = (idx - (idx % w)) / w - my;
    cxx += dx * dx;
    cyy += dy * dy;
    cxy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const vx = -uy;
  const vy = ux;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < pixels.length; i++) {
    const idx = pixels[i];
    const dx = (idx % w) - mx;
    const dy = (idx - (idx % w)) / w - my;
    const u = dx * ux + dy * uy;
    const v = dx * vx + dy * vy;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  return {
    cx: mx,
    cy: my,
    ux,
    uy,
    vx,
    vy,
    spanU: maxU - minU,
    spanV: maxV - minV,
    area: pixels.length,
  };
}

/**
 * Step across a thin ink wall from `(cx, cy)` in direction `(dx, dy)` to find the adjacent cell.
 */
function findAdjacentCell(mask, w, h, cx, cy, halfSpan, dx, dy, refArea, maxArea) {
  // Start just past the current cell's edge and probe across wall thickness (up to 16 px)
  for (let step = Math.max(2, halfSpan + 2); step <= halfSpan + 22; step += 2) {
    const px = Math.round(cx + dx * step);
    const py = Math.round(cy + dy * step);
    if (px <= 1 || px >= w - 2 || py <= 1 || py >= h - 2) break;
    if (mask[py * w + px] === 0) {
      const cell = floodWhiteCell(mask, w, h, px, py, maxArea);
      if (!cell) return null;
      // Verify similar cell area (within 0.35x .. 2.8x) so we don't jump into an aisle or huge box
      if (cell.length < refArea * 0.35 || cell.length > refArea * 2.8) return null;
      return cell;
    }
  }
  return null;
}

/**
 * Detect a grave row block (single or split pair) from a grayscale patch around a seed click.
 *
 * @param {Uint8Array} gray
 * @param {number} w
 * @param {number} h
 * @param {number} seedX
 * @param {number} seedY
 * @returns {{ corners: { x: number, y: number }[], isPair: boolean, graveCount: number } | null}
 */
export function detectRowBlockFromPatch(gray, w, h, seedX, seedY) {
  const mask = buildInkMask(gray);
  const maxCellArea = Math.floor(w * h * 0.08);
  const seedCell = floodWhiteCell(mask, w, h, seedX, seedY, maxCellArea);
  if (!seedCell) return null;

  const st = cellStats(seedCell, w);
  // Reject huge or tiny degenerate regions
  if (st.spanU < 6 || st.spanV < 6) return null;

  // March along both principal axes (+u/-u and +v/-v) to determine which axis is the row direction
  function marchAxis(axX, axY, initialHalfAlong) {
    const cells = [seedCell];
    for (const dir of [1, -1]) {
      let curStats = st;
      let halfAlong = initialHalfAlong;
      for (let k = 0; k < 80; k++) {
        const next = findAdjacentCell(
          mask,
          w,
          h,
          curStats.cx,
          curStats.cy,
          halfAlong,
          axX * dir,
          axY * dir,
          st.area,
          maxCellArea,
        );
        if (!next) break;
        const nextSt = cellStats(next, w);
        // Ensure we didn't loop back onto the same cell
        if (Math.hypot(nextSt.cx - curStats.cx, nextSt.cy - curStats.cy) < 4) break;
        cells.push(next);
        curStats = nextSt;
        halfAlong = axX === st.ux && axY === st.uy ? curStats.spanU / 2 : curStats.spanV / 2;
      }
    }
    return cells;
  }

  const cellsU = marchAxis(st.ux, st.uy, st.spanU / 2);
  const cellsV = marchAxis(st.vx, st.vy, st.spanV / 2);

  // Pick the axis with more cells as the row axis
  const alongU = cellsU.length >= cellsV.length;
  const rowCells = alongU ? cellsU : cellsV;
  const perpCells = alongU ? cellsV : cellsU;
  const rowUx = alongU ? st.ux : st.vx;
  const rowUy = alongU ? st.uy : st.vy;
  const rowVx = -rowUy;
  const rowVy = rowUx;

  // Detect split pair if perpendicular axis has exactly 2 adjacent rows (sharing middle divider)
  const isPair = perpCells.length === 2;
  const allCells = [...rowCells];

  if (isPair) {
    // Also march along the row axis starting from the partner cell on the other side!
    const partnerCell = perpCells[1];
    const pst = cellStats(partnerCell, w);
    allCells.push(partnerCell);
    const pHalf = alongU ? pst.spanU / 2 : pst.spanV / 2;
    for (const dir of [1, -1]) {
      let curStats = pst;
      let halfAlong = pHalf;
      for (let k = 0; k < 80; k++) {
        const next = findAdjacentCell(
          mask,
          w,
          h,
          curStats.cx,
          curStats.cy,
          halfAlong,
          rowUx * dir,
          rowUy * dir,
          pst.area,
          maxCellArea,
        );
        if (!next) break;
        const nextSt = cellStats(next, w);
        if (Math.hypot(nextSt.cx - curStats.cx, nextSt.cy - curStats.cy) < 4) break;
        allCells.push(next);
        curStats = nextSt;
        halfAlong = alongU ? curStats.spanU / 2 : curStats.spanV / 2;
      }
    }
  }

  // Compute tight oriented bounding box around all collected cell pixels (+2px for outer border)
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const cell of allCells) {
    for (let i = 0; i < cell.length; i++) {
      const idx = cell[i];
      const x = idx % w;
      const y = (idx - x) / w;
      const u = x * rowUx + y * rowUy;
      const v = x * rowVx + y * rowVy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }

  const pad = 2;
  minU -= pad;
  maxU += pad;
  minV -= pad;
  maxV += pad;

  const corners = [
    { x: minU * rowUx + minV * rowVx, y: minU * rowUy + minV * rowVy },
    { x: maxU * rowUx + minV * rowVx, y: maxU * rowUy + minV * rowVy },
    { x: maxU * rowUx + maxV * rowVx, y: maxU * rowUy + maxV * rowVy },
    { x: minU * rowUx + maxV * rowVx, y: minU * rowUy + maxV * rowVy },
  ];

  return {
    corners,
    isPair,
    graveCount: rowCells.length,
  };
}
