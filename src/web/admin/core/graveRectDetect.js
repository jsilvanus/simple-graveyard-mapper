/**
 * Rectangle-based grave cell detection (prototype).
 *
 * The user draws a rough rectangle around a grave row or block. Inside it we
 * look for enclosed white cells: small dark blobs (digits, symbols) are erased
 * first so they do not split a cell, then each remaining white region is kept
 * if it is cell-sized, elongated, fully inside the rectangle and not touching
 * the sampled margin.
 *
 * Pure functions on a grayscale buffer, so they run in Node tests and in the
 * browser editor alike.
 */

/**
 * @param {Uint8Array} gray row-major luminance, length w*h
 * @param {number} w
 * @param {number} h
 * @returns {number} threshold below which a pixel is ink
 */
export function inkThresholdFor(gray, w, h) {
  let sum = 0;
  for (let i = 0; i < w * h; i++) sum += gray[i];
  const mean = sum / Math.max(1, w * h);
  return Math.max(110, Math.min(200, mean - 22));
}

/**
 * Label 4-connected blobs of value `value` in a binary mask.
 * @returns {{ labels: Int32Array, count: number }}
 */
function labelBlobs(mask, w, h, value) {
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let count = 0;
  for (let s = 0; s < w * h; s++) {
    if (mask[s] !== value || labels[s] >= 0) continue;
    let sp = 0;
    stack[sp++] = s;
    labels[s] = count;
    while (sp) {
      const i = stack[--sp];
      const x = i % w;
      const y = (i - x) / w;
      if (x > 0 && mask[i - 1] === value && labels[i - 1] < 0) { labels[i - 1] = count; stack[sp++] = i - 1; }
      if (x < w - 1 && mask[i + 1] === value && labels[i + 1] < 0) { labels[i + 1] = count; stack[sp++] = i + 1; }
      if (y > 0 && mask[i - w] === value && labels[i - w] < 0) { labels[i - w] = count; stack[sp++] = i - w; }
      if (y < h - 1 && mask[i + w] === value && labels[i + w] < 0) { labels[i + w] = count; stack[sp++] = i + w; }
    }
    count++;
  }
  return { labels, count };
}

/**
 * Find grave-cell boxes inside a rectangle.
 *
 * @param {Uint8Array} gray luminance of the sampled area (rectangle plus margin)
 * @param {number} w
 * @param {number} h
 * @param {{ left: number, top: number, width: number, height: number }} rect
 *   the user's rectangle, in the sampled area's coordinates
 * @param {{ threshold?: number, minInkSize?: number, minArea?: number,
 *   maxArea?: number, minAspect?: number, margin?: number }} [opts]
 * @returns {{ x: number, y: number, w: number, h: number, area: number }[]}
 *   boxes in sampled-area coordinates
 */
export function detectCellsInRect(gray, w, h, rect, opts = {}) {
  const thr = opts.threshold ?? inkThresholdFor(gray, w, h);
  const minInk = opts.minInkSize ?? 30;
  const minArea = opts.minArea ?? 150;
  const rectArea = rect.width * rect.height;
  const maxArea = opts.maxArea ?? Math.floor(rectArea * 0.5);
  const minAspect = opts.minAspect ?? 2;
  const margin = opts.margin ?? 0;

  // 1. ink mask
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = gray[i] < thr ? 1 : 0;

  // 2. erase small ink blobs (digits, symbols) so they do not split cells
  const inkLab = labelBlobs(ink, w, h, 1);
  const inkBox = Array.from({ length: inkLab.count }, () => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1 }));
  for (let i = 0; i < w * h; i++) {
    const l = inkLab.labels[i];
    if (l < 0) continue;
    const x = i % w, y = (i - x) / w, b = inkBox[l];
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  for (let i = 0; i < w * h; i++) {
    const l = inkLab.labels[i];
    if (l < 0) continue;
    const b = inkBox[l];
    const size = Math.max(b.x1 - b.x0 + 1, b.y1 - b.y0 + 1);
    if (size < minInk) ink[i] = 0;
  }

  // 3. white cells
  const white = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) white[i] = ink[i] ? 0 : 1;
  const { labels, count } = labelBlobs(white, w, h, 1);
  const cells = Array.from({ length: count }, () => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1, area: 0 }));
  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (l < 0) continue;
    const x = i % w, y = (i - x) / w, c = cells[l];
    c.area++;
    if (x < c.x0) c.x0 = x;
    if (x > c.x1) c.x1 = x;
    if (y < c.y0) c.y0 = y;
    if (y > c.y1) c.y1 = y;
  }

  // 4. keep cell-sized, elongated, fully inside the rectangle
  const rx0 = rect.left, ry0 = rect.top, rx1 = rect.left + rect.width - 1, ry1 = rect.top + rect.height - 1;
  const out = [];
  for (const c of cells) {
    if (c.area < minArea || c.area > maxArea) continue;
    if (c.x0 <= margin || c.y0 <= margin || c.x1 >= w - 1 - margin || c.y1 >= h - 1 - margin) continue;
    if (c.x0 < rx0 || c.y0 < ry0 || c.x1 > rx1 || c.y1 > ry1) continue;
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    if (aspect < minAspect) continue;
    out.push({ x: c.x0, y: c.y0, w: bw, h: bh, area: c.area });
  }
  return out;
}

/**
 * Column-projection variant for a rectangle that covers one row of graves.
 * Vertical dividers are columns that are dark over most of the rectangle's
 * height; the space between two dividers is one grave. Gaps in the row's
 * outer edges cannot leak a cell here, unlike the flood-fill method above.
 *
 * @param {Uint8Array} gray
 * @param {number} w
 * @param {number} h
 * @param {{ left: number, top: number, width: number, height: number }} rect
 * @param {{ threshold?: number, minInkSize?: number, dividerFraction?: number,
 *   minCellWidth?: number, maxCellWidth?: number }} [opts]
 * @returns {{ x: number, y: number, w: number, h: number, area: number }[]}
 */
export function detectCellsByColumns(gray, w, h, rect, opts = {}) {
  const thr = opts.threshold ?? inkThresholdFor(gray, w, h);
  const minInk = opts.minInkSize ?? 30;
  const divFrac = opts.dividerFraction ?? 0.45;
  const minCell = opts.minCellWidth ?? 8;
  const maxCell = opts.maxCellWidth ?? Math.floor(rect.width / 2);

  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = gray[i] < thr ? 1 : 0;
  const inkLab = labelBlobs(ink, w, h, 1);
  const inkBox = Array.from({ length: inkLab.count }, () => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1 }));
  for (let i = 0; i < w * h; i++) {
    const l = inkLab.labels[i];
    if (l < 0) continue;
    const x = i % w, y = (i - x) / w, b = inkBox[l];
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  for (let i = 0; i < w * h; i++) {
    const l = inkLab.labels[i];
    if (l < 0) continue;
    const b = inkBox[l];
    if (Math.max(b.x1 - b.x0 + 1, b.y1 - b.y0 + 1) < minInk) ink[i] = 0;
  }

  // dark fraction per column, inside the rectangle's height
  const colDark = new Float64Array(rect.width);
  for (let dx = 0; dx < rect.width; dx++) {
    let n = 0;
    for (let dy = 0; dy < rect.height; dy++) n += ink[(rect.top + dy) * w + rect.left + dx];
    colDark[dx] = n / rect.height;
  }
  // divider columns: runs of columns above the fraction, keep their centre
  const dividers = [];
  let run = -1;
  for (let dx = 0; dx <= rect.width; dx++) {
    const on = dx < rect.width && colDark[dx] >= divFrac;
    if (on && run < 0) run = dx;
    if (!on && run >= 0) { dividers.push((run + dx - 1) / 2); run = -1; }
  }
  // cells between consecutive dividers
  // only cells bounded by two dividers: slivers at the rectangle edge are dropped
  const edges = dividers;
  const out = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const x0 = Math.round(edges[k]) + 1, x1 = Math.round(edges[k + 1]) - 1;
    const cw = x1 - x0 + 1;
    if (cw < minCell || cw > maxCell) continue;
    out.push({ x: rect.left + x0, y: rect.top, w: cw, h: rect.height, area: cw * rect.height });
  }
  return out;
}
