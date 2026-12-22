import { fourSides } from '../../../shared/svg/rowEnds.js';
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
      if (x > 0 && mask[i - 1] === value && labels[i - 1] < 0) {
        labels[i - 1] = count;
        stack[sp++] = i - 1;
      }
      if (x < w - 1 && mask[i + 1] === value && labels[i + 1] < 0) {
        labels[i + 1] = count;
        stack[sp++] = i + 1;
      }
      if (y > 0 && mask[i - w] === value && labels[i - w] < 0) {
        labels[i - w] = count;
        stack[sp++] = i - w;
      }
      if (y < h - 1 && mask[i + w] === value && labels[i + w] < 0) {
        labels[i + w] = count;
        stack[sp++] = i + w;
      }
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
  const inkBox = Array.from({ length: inkLab.count }, () => ({
    x0: Infinity,
    y0: Infinity,
    x1: -1,
    y1: -1,
  }));
  for (let i = 0; i < w * h; i++) {
    const l = inkLab.labels[i];
    if (l < 0) continue;
    const x = i % w,
      y = (i - x) / w,
      b = inkBox[l];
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
  const cells = Array.from({ length: count }, () => ({
    x0: Infinity,
    y0: Infinity,
    x1: -1,
    y1: -1,
    area: 0,
  }));
  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (l < 0) continue;
    const x = i % w,
      y = (i - x) / w,
      c = cells[l];
    c.area++;
    if (x < c.x0) c.x0 = x;
    if (x > c.x1) c.x1 = x;
    if (y < c.y0) c.y0 = y;
    if (y > c.y1) c.y1 = y;
  }

  // 4. keep cell-sized, elongated, fully inside the rectangle
  const rx0 = rect.left,
    ry0 = rect.top,
    rx1 = rect.left + rect.width - 1,
    ry1 = rect.top + rect.height - 1;
  const out = [];
  for (const c of cells) {
    if (c.area < minArea || c.area > maxArea) continue;
    if (c.x0 <= margin || c.y0 <= margin || c.x1 >= w - 1 - margin || c.y1 >= h - 1 - margin)
      continue;
    if (c.x0 < rx0 || c.y0 < ry0 || c.x1 > rx1 || c.y1 > ry1) continue;
    const bw = c.x1 - c.x0 + 1,
      bh = c.y1 - c.y0 + 1;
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
/**
 * Vertical divider positions inside a rectangle, as x offsets from rect.left.
 * A divider is a column that is dark over most of the rectangle's height.
 */
/**
 * Share of each column inside the rectangle's height that is ink (small blobs such as digits are
 * erased first). A real divider is dark over most of the height; a digit or symbol is not.
 */
export function columnProfile(gray, w, h, rect, opts = {}) {
  const thr = opts.threshold ?? inkThresholdFor(gray, w, h);
  const minInk = opts.minInkSize ?? 30;

  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = gray[i] < thr ? 1 : 0;
  const inkLab = labelBlobs(ink, w, h, 1);
  const inkBox = Array.from({ length: inkLab.count }, () => ({
    x0: Infinity,
    y0: Infinity,
    x1: -1,
    y1: -1,
  }));
  for (let i = 0; i < w * h; i++) {
    const l = inkLab.labels[i];
    if (l < 0) continue;
    const x = i % w,
      y = (i - x) / w,
      b = inkBox[l];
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
  return colDark;
}

/**
 * Divider candidates: runs of columns whose dark share is at least `dividerFraction`.
 * Each is returned with its centre x (from rect.left) and its strength, the largest dark share in the run.
 */
export function dividerCandidates(gray, w, h, rect, opts = {}) {
  const colDark = columnProfile(gray, w, h, rect, opts);
  const divFrac = opts.dividerFraction ?? 0.45;
  const out = [];
  let run = -1;
  let peak = 0;
  for (let dx = 0; dx <= rect.width; dx++) {
    const on = dx < rect.width && colDark[dx] >= divFrac;
    if (on) {
      if (run < 0) {
        run = dx;
        peak = 0;
      }
      peak = Math.max(peak, colDark[dx]);
    }
    if (!on && run >= 0) {
      out.push({ x: (run + dx - 1) / 2, strength: peak });
      run = -1;
    }
  }
  return out;
}

/** Divider centre positions only (see dividerCandidates). */
export function columnDividers(gray, w, h, rect, opts = {}) {
  return dividerCandidates(gray, w, h, rect, opts).map((c) => c.x);
}

export function detectCellsByColumns(gray, w, h, rect, opts = {}) {
  const minCell = opts.minCellWidth ?? 8;
  const maxCell = opts.maxCellWidth ?? Math.floor(rect.width / 2);
  const edges = columnDividers(gray, w, h, rect, opts);
  // cells between consecutive dividers; only cells bounded by two dividers are kept
  const out = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const x0 = Math.round(edges[k]) + 1,
      x1 = Math.round(edges[k + 1]) - 1;
    const cw = x1 - x0 + 1;
    if (cw < minCell || cw > maxCell) continue;
    out.push({ x: rect.left + x0, y: rect.top, w: cw, h: rect.height, area: cw * rect.height });
  }
  return regulariseRow(out, opts.expectedCount);
}

/** Median of a non-empty number array. */
function median(values) {
  const v = values.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Merge two neighbouring boxes into one (their shared divider is dropped). */
function mergePair(a, b) {
  const x = Math.min(a.x, b.x);
  const w = Math.max(a.x + a.w, b.x + b.w) - x;
  return { x, y: a.y, w, h: a.h, area: w * a.h };
}

/**
 * Make one row's boxes agree with the typical grave width. Boxes much narrower
 * than the median are merged into their narrower neighbour; with an expected
 * count, the closest pairs are merged (too many) or the widest box is halved
 * (too few). Boxes that stay far from the median are flagged, not hidden.
 *
 * @param {{ x: number, y: number, w: number, h: number, area: number }[]} cells
 * @param {number} [expectedCount]
 * @returns {{ x: number, y: number, w: number, h: number, area: number, flag?: string }[]}
 */
export function regulariseRow(cells, expectedCount) {
  let row = cells.slice().sort((a, b) => a.x - b.x);
  if (row.length === 0) return row;
  let med = median(row.map((c) => c.w));

  // 1. drop dividers that leave a sliver: merge a narrow box into its narrower neighbour
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < row.length; i++) {
      if (row[i].w >= 0.6 * med) continue;
      const left = row[i - 1],
        right = row[i + 1];
      const pick = [left, right].filter(Boolean).sort((p, q) => p.w - q.w)[0];
      if (!pick) continue;
      const other = pick === left ? i - 1 : i + 1;
      const j = Math.min(i, other),
        k = Math.max(i, other);
      const merged = mergePair(row[j], row[k]);
      if (merged.w > 1.5 * med) continue;
      row.splice(j, 2, merged);
      changed = true;
      break;
    }
  }

  // 2. adjust to the expected count when the user gave one
  if (expectedCount && expectedCount > 0) {
    while (row.length > expectedCount) {
      // merge the pair whose combined width is closest to the median
      let best = -1,
        bestDev = Infinity;
      for (let i = 0; i + 1 < row.length; i++) {
        const dev = Math.abs(mergePair(row[i], row[i + 1]).w - med);
        if (dev < bestDev) {
          bestDev = dev;
          best = i;
        }
      }
      row.splice(best, 2, mergePair(row[best], row[best + 1]));
    }
    while (row.length < expectedCount) {
      // halve the widest box
      let wi = 0;
      for (let i = 1; i < row.length; i++) if (row[i].w > row[wi].w) wi = i;
      const c = row[wi];
      const hw = Math.floor(c.w / 2);
      if (hw < 4) break;
      const a = { x: c.x, y: c.y, w: hw, h: c.h, area: hw * c.h };
      const b = { x: c.x + hw + 1, y: c.y, w: c.w - hw - 1, h: c.h, area: (c.w - hw - 1) * c.h };
      row.splice(wi, 1, a, b);
    }
    med = median(row.map((c) => c.w));
  }

  // 3. flag boxes still far from the typical width
  return row.map((c) => {
    const ratio = c.w / med;
    if (ratio < 0.6 || ratio > 1.5) return { ...c, flag: 'width' };
    return c;
  });
}

/**
 * Sample a grey buffer along a straight grid. Column i runs along u from the
 * origin, row j runs along v. Nearest-neighbour sampling; outside the source is white.
 *
 * @param {Uint8Array} gray
 * @param {number} w
 * @param {number} h
 * @param {{ x: number, y: number }} origin
 * @param {{ x: number, y: number }} u unit vector along the row
 * @param {{ x: number, y: number }} v unit vector across the row
 * @param {number} outW
 * @param {number} outH
 * @returns {Uint8Array}
 */
export function straightenGray(gray, w, h, origin, u, v, outW, outH) {
  const out = new Uint8Array(outW * outH);
  for (let j = 0; j < outH; j++) {
    for (let i = 0; i < outW; i++) {
      const x = Math.round(origin.x + i * u.x + j * v.x);
      const y = Math.round(origin.y + i * u.y + j * v.y);
      out[j * outW + i] = x >= 0 && y >= 0 && x < w && y < h ? gray[y * w + x] : 255;
    }
  }
  return out;
}

const LINE_GAP_WEIGHT = 2;
const UNCLEAR_COST = 1.0;
const MIN_DIVIDER_SHARE = 0.45;
/** A line must keep at least this share of a typical grave from the start, the end and its neighbours. */
const MIN_GAP = 0.5;

/**
 * Choose the count-1 inner lines of one row from the divider candidates, all at once.
 * A dynamic program chooses, for each line, a candidate or "unclear". A candidate scores its
 * strength (the share of the height that is dark, so digits and symbols score low). Each gap
 * between chosen lines is compared with the typical grave width, using the number of graves
 * between them, so one wrong pick cannot shift every line after it. The start and end of the
 * row are anchors. The typical width is refitted to the chosen lines and the choice repeated.
 *
 * @param {({ x: number, strength: number } | number)[]} dividers candidates along the row (0 at the start);
 *   a plain number counts as a full-strength divider
 * @param {number} length row length on the same axis
 * @param {number} count graves in the row
 * @returns {{ lines: number[], unclear: number[] }} the count-1 line positions, and the 1-based
 *   indices of lines with no clear divider (line j lies before grave j+1)
 */
export function fitGraveRow(dividers, length, count) {
  const n = Math.max(1, Math.floor(count));
  const cands = dividers
    .map((d) => (typeof d === 'number' ? { x: d, strength: 1 } : d))
    .filter((c) => c.strength >= MIN_DIVIDER_SHARE)
    .sort((p, q) => p.x - q.x);
  let b = length / n;
  let chosen = new Array(n).fill(null);
  for (let pass = 0; pass < 3; pass++) {
    chosen = solveLines(cands, n, length, b);
    const pts = [];
    for (let j = 1; j < n; j++) if (chosen[j] != null) pts.push([j, chosen[j]]);
    if (pts.length >= 2) {
      const m = pts.length;
      let sx = 0,
        sy = 0,
        sxx = 0,
        sxy = 0;
      for (const [x, y] of pts) {
        sx += x;
        sy += y;
        sxx += x * x;
        sxy += x * y;
      }
      const denom = m * sxx - sx * sx;
      if (denom !== 0) {
        b = (m * sxy - sx * sy) / denom;
      }
    }
  }
  // Unclear lines sit evenly between the nearest chosen lines; 0 and length are anchors.
  const lines = [];
  const unclear = [];
  for (let j = 1; j < n; j++) {
    if (chosen[j] != null) {
      lines.push(chosen[j]);
      continue;
    }
    unclear.push(j);
    let lo = j - 1;
    while (lo > 0 && chosen[lo] == null) lo--;
    let hi = j + 1;
    while (hi < n && chosen[hi] == null) hi++;
    const from = lo === 0 ? 0 : chosen[lo];
    const to = hi === n ? length : chosen[hi];
    lines.push(from + ((to - from) * (j - lo)) / (hi - lo));
  }
  return { lines, unclear };
}

/**
 * Dynamic program over the candidates for lines 1..n-1 (see fitGraveRow). best[j][k] is the best
 * score of lines 1..j when line j sits on candidate k. Lines between two chosen lines are unclear and
 * cost UNCLEAR_COST each. The gap from a chosen line to the next is compared with the number of
 * graves between them, times the typical width b.
 * @returns {(number | null)[]} chosen position per line index j (null = unclear)
 */
function solveLines(cands, n, length, b) {
  const M = cands.length;
  const best = Array.from({ length: n }, () => new Array(M).fill(-Infinity));
  const parent = Array.from({ length: n }, () => new Array(M).fill(null));
  for (let j = 1; j < n; j++) {
    for (let k = 0; k < M; k++) {
      const x = cands[k].x;
      const startErr = x / b - j;
      let v = cands[k].strength - LINE_GAP_WEIGHT * startErr * startErr - (j - 1) * UNCLEAR_COST;
      let from = null;
      if (x < MIN_GAP * b * j) continue;
      for (let jp = 1; jp < j; jp++) {
        for (let kp = 0; kp < M; kp++) {
          if (best[jp][kp] === -Infinity || cands[kp].x >= x) continue;
          if (x - cands[kp].x < MIN_GAP * b * (j - jp)) continue;
          const err = (x - cands[kp].x) / b - (j - jp);
          const score =
            best[jp][kp] +
            cands[k].strength -
            LINE_GAP_WEIGHT * err * err -
            (j - jp - 1) * UNCLEAR_COST;
          if (score > v) {
            v = score;
            from = { j: jp, k: kp };
          }
        }
      }
      best[j][k] = v;
      parent[j][k] = from;
    }
  }
  let bestTotal = -(n - 1) * UNCLEAR_COST;
  let end = null;
  for (let j = 1; j < n; j++) {
    for (let k = 0; k < M; k++) {
      if (best[j][k] === -Infinity) continue;
      const x = cands[k].x;
      if (length - x < MIN_GAP * b * (n - j)) continue;
      const endErr = (length - x) / b - (n - j);
      const total = best[j][k] - LINE_GAP_WEIGHT * endErr * endErr - (n - 1 - j) * UNCLEAR_COST;
      if (total > bestTotal) {
        bestTotal = total;
        end = { j, k };
      }
    }
  }
  const chosen = new Array(n).fill(null);
  for (let st = end; st; st = parent[st.j][st.k]) chosen[st.j] = cands[st.k].x;
  return chosen;
}

/**
 * Straight frame of a row from its four corners: u runs along the long sides,
 * v across them. Returns the start corner, the two unit axes and the size in pixels.
 *
 * With `axis` (the row's stored start-to-end direction), u runs along the side (0→1 or 1→2)
 * better aligned with it, instead of the longer side.
 */
export function rowFrame(c, axis = null) {
  const dist = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
  const longA = axis
    ? Math.abs(cosTo(c[0], c[1], axis)) >= Math.abs(cosTo(c[1], c[2], axis))
    : dist(c[0], c[1]) >= dist(c[1], c[2]);
  const origin = longA ? c[0] : c[1];
  const dir = longA ? c[1] : c[2];
  const other = longA ? c[3] : c[0];
  const len = dist(origin, dir);
  if (len < 1) return null;
  const u = { x: (dir.x - origin.x) / len, y: (dir.y - origin.y) / len };
  let v = { x: -u.y, y: u.x };
  if ((other.x - origin.x) * v.x + (other.y - origin.y) * v.y < 0) v = { x: -v.x, y: -v.y };
  const proj = (p) => ({
    u: (p.x - origin.x) * u.x + (p.y - origin.y) * u.y,
    v: (p.x - origin.x) * v.x + (p.y - origin.y) * v.y,
  });
  const pr = c.map(proj);
  const uMin = Math.min(...pr.map((q) => q.u));
  const uMax = Math.max(...pr.map((q) => q.u));
  const vMin = Math.min(...pr.map((q) => q.v));
  const vMax = Math.max(...pr.map((q) => q.v));
  const outW = Math.round(uMax - uMin);
  const outH = Math.round(vMax - vMin);
  if (outW < 8 || outH < 8) return null;
  return {
    start: { x: origin.x + uMin * u.x + vMin * v.x, y: origin.y + uMin * u.y + vMin * v.y },
    u,
    v,
    outW,
    outH,
  };
}

/**
 * The four corners of a drawn row, in order, read from its own sides. A row with extra points
 * along its sides (a middle point on a short side, say) is read from those sides, not from the
 * upright bounding box. Returns null when the points do not form four straight sides.
 *
 * @param {{ x: number, y: number }[]} points
 * @returns {{ x: number, y: number }[] | null}
 */
export function rowDetectCorners(points) {
  const sides = fourSides(points);
  return sides ? sides.corners.map((i) => points[i]) : null;
}

/** Cosine of the angle between the side p→q and the direction `axis`. */
function cosTo(p, q, axis) {
  const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  return ((q.x - p.x) * axis.x + (q.y - p.y) * axis.y) / len;
}

/** True when the frame's u runs against the row's stored start-to-end direction. */
export function runsAgainstAxis(frame, axis) {
  return frame.u.x * axis.x + frame.u.y * axis.y < 0;
}

/**
 * Widths (in the same unit as the row's count) of the graves between the divider lines, in
 * stored order. Lines are positions along the frame; `reversed` lists the widths from the other
 * end, so the stored first width is the row's stored start.
 *
 * @param {number[]} lines divider positions in frame pixels, in order
 * @param {number} outW frame length in pixels
 * @param {number} count graves in the row
 * @param {boolean} [reversed]
 * @returns {number[]}
 */
export function widthsFromLines(lines, outW, count, reversed = false) {
  const edges = [0];
  for (const line of lines) {
    edges.push(Math.min(outW - 1, Math.max(edges[edges.length - 1] + 1, line)));
  }
  edges.push(outW);
  const widths = edges.slice(1).map((e, i) => ((e - edges[i]) / outW) * count * 2.1);
  return reversed ? widths.reverse() : widths;
}

/**
 * Count the graves of one row from its divider candidates. Returns null unless the spacing is
 * regular: every gap between neighbouring dividers (the row ends included) must be between 0.6
 * and 1.5 times the median gap. A missing divider makes a double gap, so the count is then left
 * to the user.
 *
 * @param {({ x: number, strength: number } | number)[]} dividers candidates along the row
 * @param {number} length row length on the same axis
 * @returns {number | null} graves in the row, or null when the spacing is not regular
 */
export function estimateGraveCount(dividers, length) {
  const cands = dividers
    .map((d) => (typeof d === 'number' ? { x: d, strength: 1 } : d))
    .filter((c) => c.strength >= MIN_DIVIDER_SHARE)
    .sort((p, q) => p.x - q.x);
  if (cands.length < 2) return null;
  const rough = [];
  for (let i = 1; i < cands.length; i++) rough.push(cands[i].x - cands[i - 1].x);
  const width0 = median(rough);
  const inner = cands.filter((c) => c.x > 0.4 * width0 && c.x < length - 0.4 * width0);
  const merged = [];
  for (const c of inner) {
    const last = merged[merged.length - 1];
    if (last && c.x - last.x < 0.4 * width0) {
      if (c.strength > last.strength) merged[merged.length - 1] = c;
    } else merged.push(c);
  }
  const edges = [0, ...merged.map((c) => c.x), length];
  const gaps = [];
  for (let i = 1; i < edges.length; i++) gaps.push(edges[i] - edges[i - 1]);
  const width = median(gaps);
  if (!(width > 0)) return null;
  if (!gaps.every((g) => g >= 0.6 * width && g <= 1.5 * width)) return null;
  return Math.max(1, Math.round(length / width));
}
