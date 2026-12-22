/**
 * Corner finder for grave rows. Pure: it works on a grey image in Node or the browser.
 *
 * Input: a grey image and a rough four-point rectangle around a row (or around two rows back to
 * back), as a person drags it. Output: the four corners along the printed lines, in image pixels.
 *
 * Method: every possible outline in the box is scored as a whole, and the best one wins.
 * 1. Ink is measured against the paper around it, so shaded and faded prints count alike.
 * 2. The angle is the one where the ink gathers best into two crossing directions of lines.
 * 3. In the row's own frame, the candidates for long sides are the straightest stretches of ink.
 *    For each pair of them, the candidates for ends are the dividers between the two lines and
 *    the places where both long lines stop.
 * 4. The score of an outline adds up: ink along its long sides, dividers at grave spacing just
 *    inside both of them, ink at its ends, long lines that stop there, the grave count when it is
 *    known, and how well the box fits as a loose drag around it.
 * 5. The sides of the best outline are fitted to the ink, and cross at the corners.
 *
 * The confidence is the lead over the best outline with other corners. Measured on 48 rows drawn
 * by hand in one section of one map: see docs/corner-finder.md.
 */

const DEG = Math.PI / 180;
/** Image read around the rough box, and the part of it searched in the row's frame (px). */
const PAD = 45;
const FRAME_PAD = 30;
/** How far outside the row a side of a dragged box lies: the usual distance and its spread (px). */
const DRAG_LOOSE = 9;
const DRAG_SPREAD = 10;
const MAX_LINES = 16;
/** Smallest row thickness and length (px). */
const MIN_SIZE = 20;
/** Length of long line looked at on each side of an end, to see if the line stops there (px). */
const STOP_LENGTH = 14;
/** Largest common lean of the dividers, in steps of one degree. */
const MAX_LEAN = 4;
/** An outline whose corners all lie this near the best one's is the same answer (px). */
const SAME_ANSWER = 10;
/** Lead over the next answer needed to be confident, without and with a known grave count. */
const LEAD = 2.5;
const LEAD_WITH_COUNT = 1.5;
const MIN_SCORE = 8;

const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
const clamp01 = (x) => clamp(x, 0, 1);
/** 0 for a line that is not there, 1 for one with little missing. */
const grade = (share) => clamp01((share - 0.35) / 0.5);
const median = (values) => values.slice().sort((a, b) => a - b)[values.length >> 1];
const range = (values) => [Math.min(...values), Math.max(...values)];

/** Running sums, so that the mean over any stretch is two look-ups. */
function runningSum(length, valueAt) {
  const sum = new Float32Array(length + 1);
  for (let i = 0; i < length; i++) sum[i + 1] = sum[i] + valueAt(i);
  return sum;
}

/** Ink strength 0..1 for a window of the image, against the paper brightness around each pixel. */
function inkMap(image, x0, y0, w, h) {
  const { data, width, height } = image;
  const at = (x, y) => {
    const xi = x + x0;
    const yi = y + y0;
    return xi < 0 || yi < 0 || xi >= width || yi >= height ? 255 : data[yi * width + xi];
  };
  // Paper brightness on a coarse grid: the level that a third of the pixels around exceed.
  const block = 16;
  const bw = Math.ceil(w / block) + 1;
  const bh = Math.ceil(h / block) + 1;
  const paper = new Float32Array(bw * bh);
  const hist = new Uint32Array(256);
  for (let j = 0; j < bh; j++) {
    for (let i = 0; i < bw; i++) {
      hist.fill(0);
      let n = 0;
      for (let y = (j - 1) * block; y < (j + 1) * block; y += 2) {
        for (let x = (i - 1) * block; x < (i + 1) * block; x += 2) {
          hist[at(x, y)]++;
          n++;
        }
      }
      let level = 255;
      let above = hist[255];
      while (level > 0 && above < 0.35 * n) above += hist[--level];
      paper[j * bw + i] = level;
    }
  }
  const ink = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const j = Math.floor(y / block);
    const ty = y / block - j;
    for (let x = 0; x < w; x++) {
      const i = Math.floor(x / block);
      const tx = x / block - i;
      const o = j * bw + i;
      const upper = paper[o] * (1 - tx) + paper[o + 1] * tx;
      const lower = paper[o + bw] * (1 - tx) + paper[o + bw + 1] * tx;
      ink[y * w + x] = clamp01((upper * (1 - ty) + lower * ty - at(x, y) - 18) / 50);
    }
  }
  return ink;
}

/** True when the point is inside the four-point shape, whichever way round it goes. */
function insideQuad(quad, x, y) {
  let side = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    side += Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
  }
  return Math.abs(side) === 4;
}

/** The angle (radians, within 45 degrees of `base`) at which the ink lines up best, or null. */
function findAngle(ink, w, h, rough, base) {
  const xs = [];
  const ys = [];
  const weights = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = ink[y * w + x];
      if (v > 0.25 && insideQuad(rough, x, y)) {
        xs.push(x - w / 2);
        ys.push(y - h / 2);
        weights.push(v);
      }
    }
  }
  if (xs.length < 100) return null;
  const step = Math.max(1, Math.round(xs.length / 12000));
  const size = Math.ceil(Math.hypot(w, h)) + 4;
  const across = new Float32Array(size);
  const along = new Float32Array(size);
  // Sharp steps in the two ink profiles: the row's lines run along both of them.
  const score = (angle) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    across.fill(0);
    along.fill(0);
    for (let i = 0; i < xs.length; i += step) {
      across[Math.round(-xs[i] * s + ys[i] * c + size / 2)] += weights[i];
      along[Math.round(xs[i] * c + ys[i] * s + size / 2)] += weights[i];
    }
    let sum = 0;
    for (let i = 2; i < size; i++) {
      sum += (across[i] - across[i - 2]) ** 2 + (along[i] - along[i - 2]) ** 2;
    }
    return sum;
  };
  let best = { angle: base, score: -1 };
  const consider = (angle) => {
    const s = score(angle);
    if (s > best.score) best = { angle, score: s };
  };
  for (let d = -45; d < 45; d++) consider(base + d * DEG);
  const coarse = best.angle;
  for (let k = -5; k <= 5; k++) consider(coarse + 0.2 * k * DEG);
  return best.angle;
}

/** The ink resampled so that the row runs along x. */
function rowFrame(ink, w, h, angle, rough) {
  const u = { x: Math.cos(angle), y: Math.sin(angle) };
  const v = { x: -u.y, y: u.x };
  const [x0, x1] = range(rough.map((p) => p.x * u.x + p.y * u.y));
  const [y0, y1] = range(rough.map((p) => p.x * v.x + p.y * v.y));
  const ox = x0 - FRAME_PAD;
  const oy = y0 - FRAME_PAD;
  const W = Math.ceil(x1 + FRAME_PAD - ox);
  const H = Math.ceil(y1 + FRAME_PAD - oy);
  const toImage = (x, y) => ({
    x: (ox + x) * u.x + (oy + y) * v.x,
    y: (ox + x) * u.y + (oy + y) * v.y,
  });
  const grid = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const p = toImage(i, j);
      const x = Math.floor(p.x);
      const y = Math.floor(p.y);
      if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) continue;
      const a = p.x - x;
      const b = p.y - y;
      const o = y * w + x;
      grid[j * W + i] =
        (ink[o] * (1 - a) + ink[o + 1] * a) * (1 - b) +
        (ink[o + w] * (1 - a) + ink[o + w + 1] * a) * b;
    }
  }
  // Ink on the pixel or next to it, across (for long lines) and along (for dividers).
  const nearY = new Float32Array(W * H);
  const nearX = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const o = j * W + i;
      const g = grid[o];
      nearY[o] = Math.min(1, 1.6 * Math.max(g, j ? grid[o - W] : 0, j < H - 1 ? grid[o + W] : 0));
      nearX[o] = Math.min(1, 1.6 * Math.max(g, i ? grid[o - 1] : 0, i < W - 1 ? grid[o + 1] : 0));
    }
  }
  return { W, H, grid, nearX, nearY, toImage };
}

/** Candidates for long sides: the best stretches of ink over every offset and small slope. */
function findLongLines({ W, H, nearY }) {
  const xm = W / 2;
  const slopeStep = 3 / W;
  const slopes = Math.ceil(0.022 / slopeStep);
  const found = [];
  for (let k = -slopes; k <= slopes; k++) {
    const slope = k * slopeStep;
    for (let c = 2; c < H - 2; c++) {
      let run = 0;
      let start = 0;
      let best = { score: 0, from: 0, to: 0 };
      for (let x = 0; x < W; x += 2) {
        const y = Math.round(c + slope * (x - xm));
        run += (y >= 0 && y < H ? nearY[y * W + x] : 0) - 0.45;
        if (run < 0) {
          run = 0;
          start = x + 2;
        } else if (run > best.score) {
          best = { score: run, from: start, to: x };
        }
      }
      if (best.score > 6) found.push({ ...best, slope, y: (x) => c + slope * (x - xm) });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const lines = [];
  for (const line of found) {
    if (lines.length >= MAX_LINES || line.score < 0.15 * found[0].score) break;
    const m = (line.from + line.to) / 2;
    const same = lines.some(
      (o) => Math.abs(o.y(m) - line.y(m)) < 5 && line.from < o.to && line.to > o.from,
    );
    if (!same) lines.push(line);
  }
  lines.sort((a, b) => a.y(xm) - b.y(xm));

  const inkAt = (x, y) => (y >= 0 && y < H ? nearY[y * W + x] : 0);
  for (const line of lines) {
    const row = (x) => Math.round(line.y(x));
    const on = runningSum(W, (x) =>
      Math.max(inkAt(x, row(x) - 1), inkAt(x, row(x)), inkAt(x, row(x) + 1)),
    );
    const above = runningSum(W, (x) => inkAt(x, row(x) - 8));
    const below = runningSum(W, (x) => inkAt(x, row(x) + 8));
    /** Share of the stretch a..b that has ink. */
    line.cover = (a, b) => {
      const from = clamp(Math.round(a), 0, W);
      const to = clamp(Math.round(b), 0, W);
      return to > from ? (on[to] - on[from]) / (to - from) : 0;
    };
    /** The same, less when there is ink on both sides too: a band of digits is not a line. */
    line.clearCover = (a, b) => {
      const from = clamp(Math.round(a), 0, W);
      const to = clamp(Math.round(b), 0, W);
      const n = to - from || 1;
      const around = Math.min(above[to] - above[from], below[to] - below[from]) / n;
      return (on[to] - on[from]) / n - 0.7 * Math.max(0, around - 0.25);
    };
  }
  return lines;
}

/** Share of ink per column between two long lines, for dividers leaning by `lean`. */
function dividerProfile({ W, H, nearX }, top, bottom, thickness, lean, stepX, stepY) {
  const inset = Math.max(3, 0.1 * thickness);
  const profile = new Float32Array(W);
  for (let x = 0; x < W; x += stepX) {
    const y0 = Math.max(0, top.y(x) + inset);
    const y1 = Math.min(H - 1, bottom.y(x) - inset);
    const ym = (y0 + y1) / 2;
    let sum = 0;
    let n = 0;
    for (let y = Math.ceil(y0); y <= y1; y += stepY) {
      const xi = Math.round(x + lean * (y - ym));
      if (xi >= 0 && xi < W) sum += nearX[y * W + xi];
      n++;
    }
    profile[x] = n ? sum / n : 0;
  }
  return profile;
}

/** The common lean of the dividers between two long lines. */
function findLean(frame, top, bottom, thickness) {
  const stepY = Math.max(2, Math.round(thickness / 25));
  let best = { lean: 0, sharp: -1 };
  for (let k = -MAX_LEAN; k <= MAX_LEAN; k++) {
    const lean = k * 0.0175;
    const profile = dividerProfile(frame, top, bottom, thickness, lean, 2, stepY);
    let sharp = 0;
    for (let x = 0; x < frame.W; x += 2) if (profile[x] > 0.4) sharp += (profile[x] - 0.4) ** 2;
    sharp *= 1 - 0.01 * Math.abs(k);
    if (sharp > best.sharp) best = { lean, sharp };
  }
  return best.lean;
}

/**
 * Dividers that meet a long line, just inside the row (`into` is 1 below the line, -1 above it).
 * Between rows there are none, so this tells a row from the strip between two rows.
 */
function cellsAlong({ W, H, nearX }, line, into, thickness, lean) {
  const marks = [];
  const covered = new Float32Array(W);
  const reach = Math.min(70, 1.1 * thickness);
  let start = -1;
  for (let x = 0; x < W; x++) {
    let sum = 0;
    if (x > 0 && x < W - 1) {
      for (let d = 5; d <= 15; d++) {
        const y = Math.round(line.y(x)) + into * d;
        const xi = Math.round(x + lean * into * (d - thickness / 2));
        if (y >= 0 && y < H && xi >= 0 && xi < W) sum += nearX[y * W + xi];
      }
    }
    if (sum / 11 > 0.55) {
      if (start < 0) start = x;
    } else if (start >= 0) {
      if (x - start < 14) {
        const mark = (x + start) >> 1;
        const last = marks[marks.length - 1];
        if (marks.length && mark - last <= reach) covered.fill(1, last, mark);
        marks.push(mark);
      }
      start = -1;
    }
  }
  const sum = runningSum(W, (x) => covered[x]);
  return { marks, share: (a, b) => (sum[Math.round(b)] - sum[Math.round(a)]) / (b - a) };
}

/** Candidates for the ends: dividers, and places where both long lines stop without one. */
function findEnds(W, profile, top, bottom) {
  // Near 1 when both long lines reach x and go no further in direction `dir`.
  const stop = (x, dir) => {
    const inner = dir < 0 ? [x, x + STOP_LENGTH] : [x - STOP_LENGTH, x];
    const outer = dir < 0 ? [x - STOP_LENGTH - 3, x - 3] : [x + 3, x + STOP_LENGTH + 3];
    return (
      Math.min(top.cover(...inner), bottom.cover(...inner)) -
      Math.max(top.cover(...outer), bottom.cover(...outer))
    );
  };
  const stopNear = (x, dir) => Math.max(stop(x, dir), stop(x - 2, dir), stop(x + 2, dir));
  const ends = [];
  for (let x = 3; x < W - 3; x++) {
    if (!(profile[x] > 0.3)) continue;
    let peak = true;
    for (let d = -4; d <= 4 && peak; d++) {
      const other = profile[x + d];
      if (other > profile[x] || (other === profile[x] && d < 0)) peak = false;
    }
    if (peak) ends.push({ x, line: profile[x], left: stopNear(x, -1), right: stopNear(x, 1) });
  }
  const dividers = ends.map((e) => e.x);
  for (const dir of [-1, 1]) {
    let best = null;
    for (let x = 3; x < W - 3; x++) {
      const s = stop(x, dir);
      if (s > 0.6 && (!best || s > best.s) && !dividers.some((d) => Math.abs(d - x) < 13)) {
        best = { x, s };
      }
    }
    if (best) {
      ends.push({
        x: best.x,
        line: 0,
        left: dir < 0 ? best.s : 0,
        right: dir > 0 ? best.s : 0,
        bare: dir,
      });
    }
  }
  return { ends, dividers };
}

/** Graves between two ends, from the dividers seen; a wide gap counts as several graves. */
export function countCells(marks, a, b) {
  const xs = [a, ...marks.filter((x) => x > a + 8 && x < b - 8), b];
  const gaps = xs.slice(1).map((x, i) => x - xs[i]);
  const usual = median(gaps);
  let count = 0;
  let carry = 0;
  for (const gap of gaps) {
    if (gap + carry < 0.5 * usual) {
      carry += gap;
    } else {
      count += Math.max(1, Math.round((gap + carry) / usual));
      carry = 0;
    }
  }
  return count;
}

/** How unlikely the rough box is as a loose drag around an outline; 0 for the usual looseness. */
function dragCost(rough, loose) {
  const length = Math.hypot(rough[1].x - rough[0].x, rough[1].y - rough[0].y) || 1;
  const u = { x: (rough[1].x - rough[0].x) / length, y: (rough[1].y - rough[0].y) / length };
  const v = { x: -u.y, y: u.x };
  const extent = (points) => [
    ...range(points.map((p) => p.x * u.x + p.y * u.y)),
    ...range(points.map((p) => p.x * v.x + p.y * v.y)),
  ];
  const cost = (outside) => {
    const z = Math.abs(outside - loose) / DRAG_SPREAD;
    return z < 2 ? (z * z) / 2 : 2 * z - 2;
  };
  const box = extent(rough);
  return (outline) => {
    const e = extent(outline);
    return cost(e[0] - box[0]) + cost(box[1] - e[1]) + cost(e[2] - box[2]) + cost(box[3] - e[3]);
  };
}

/** Every plausible outline for rows running at `angle`, best first. */
function findOutlines(ink, w, h, angle, rough, { graveCount, loose }) {
  const frame = rowFrame(ink, w, h, angle, rough);
  const lines = findLongLines(frame);
  const cost = dragCost(rough, loose);
  const xm = frame.W / 2;
  const outlines = [];
  const endScore = (line, stops) =>
    2 * Math.max(grade(line), 0.7 * clamp01(stops)) + 2 * clamp(stops, -1, 1);

  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const top = lines[i];
      const bottom = lines[j];
      const thickness = bottom.y(xm) - top.y(xm);
      if (thickness < MIN_SIZE || Math.abs(top.slope - bottom.slope) > 0.03) continue;
      const lean = findLean(frame, top, bottom, thickness);
      const stepY = Math.max(1, Math.round(thickness / 50));
      const profile = dividerProfile(frame, top, bottom, thickness, lean, 1, stepY);
      const { ends, dividers } = findEnds(frame.W, profile, top, bottom);
      const upper = cellsAlong(frame, top, 1, thickness, lean);
      const lower = cellsAlong(frame, bottom, -1, thickness, lean);
      const shift = (lean * thickness) / 2;
      for (const left of ends) {
        if (left.bare === 1) continue;
        for (const right of ends) {
          if (right.bare === -1 || right.x - left.x < MIN_SIZE) continue;
          const topCover = top.clearCover(left.x, right.x);
          const bottomCover = bottom.clearCover(left.x, right.x);
          if (topCover < 0.4 || bottomCover < 0.4) continue;
          const corners = [
            frame.toImage(left.x - shift, top.y(left.x)),
            frame.toImage(right.x - shift, top.y(right.x)),
            frame.toImage(right.x + shift, bottom.y(right.x)),
            frame.toImage(left.x + shift, bottom.y(left.x)),
          ];
          const score =
            4 * (grade(topCover) + grade(bottomCover)) +
            2.5 * (grade(upper.share(left.x, right.x)) + grade(lower.share(left.x, right.x))) +
            endScore(left.line, left.left) +
            endScore(right.line, right.right) -
            cost(corners);
          const marks = [upper.marks, lower.marks, dividers];
          outlines.push({
            score,
            corners,
            top,
            bottom,
            left,
            right,
            lean,
            thickness,
            marks,
            frame,
          });
        }
      }
    }
  }
  const byScore = (a, b) => b.score - a.score;
  outlines.sort(byScore);
  if (!(graveCount > 1)) return outlines.slice(0, 200);
  // Two rows back to back have different dividers, so either side may have the known count.
  const kept = outlines.slice(0, 600);
  for (const o of kept) {
    const misses = o.marks.map((m) => Math.abs(countCells(m, o.left.x, o.right.x) - graveCount));
    o.score -= 2.5 * Math.min(3, ...misses);
  }
  return kept.sort(byScore).slice(0, 200);
}

/** Weighted least-squares line v = a + b t with outliers removed, or null. */
function fitLine(points) {
  let kept = points;
  let line = null;
  for (let pass = 0; pass < 4; pass++) {
    if (kept.length < 3) return null;
    let sum = 0;
    let mt = 0;
    let mv = 0;
    for (const p of kept) {
      sum += p.w;
      mt += p.w * p.t;
      mv += p.w * p.v;
    }
    mt /= sum;
    mv /= sum;
    let stt = 0;
    let stv = 0;
    for (const p of kept) {
      stt += p.w * (p.t - mt) ** 2;
      stv += p.w * (p.t - mt) * (p.v - mv);
    }
    const b = stt > 0 ? stv / stt : 0;
    line = { a: mv - b * mt, b };
    const off = kept.map((p) => Math.abs(p.v - line.a - line.b * p.t));
    const limit = Math.max(1, 2.5 * median(off));
    const next = kept.filter((_, i) => off[i] <= limit);
    if (next.length === kept.length) break;
    kept = next;
  }
  return line;
}

/** The outline's corners, with each side fitted to the middle of its ink. */
function refine({ top, bottom, left, right, lean, thickness, frame }) {
  const { W, H, grid, toImage } = frame;
  const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? grid[y * W + x] : 0);
  const middle = (inkAt, centre, radius) => {
    let sum = 0;
    let moment = 0;
    for (let d = -radius; d <= radius; d++) {
      const g = inkAt(centre + d);
      sum += g;
      moment += g * d;
    }
    return sum > 0.5 ? { v: centre + moment / sum, w: Math.min(sum, 3) } : null;
  };
  const fitLong = (line) => {
    const points = [];
    for (let x = Math.ceil(left.x) + 3; x < right.x - 3; x++) {
      const m = middle((y) => at(x, y), Math.round(line.y(x)), 3);
      if (m) points.push({ t: x, ...m });
    }
    return fitLine(points) ?? { a: line.y(0), b: line.slope };
  };
  const topLine = fitLong(top);
  const bottomLine = fitLong(bottom);
  const ym = (top.y(left.x) + bottom.y(right.x)) / 2;
  const fitEnd = (end) => {
    const plain = { a: end.x - lean * ym, b: lean };
    if (end.bare) return plain;
    const points = [];
    const y1 = bottomLine.a + bottomLine.b * end.x - 4;
    for (let y = Math.ceil(topLine.a + topLine.b * end.x) + 4; y < y1; y++) {
      const m = middle((x) => at(x, y), Math.round(end.x + lean * (y - ym)), 4);
      if (m) points.push({ t: y, ...m });
    }
    const line = points.length > 0.4 * thickness ? fitLine(points) : null;
    return line && Math.abs(line.b - lean) < 0.06 ? line : plain;
  };
  const leftLine = fitEnd(left);
  const rightLine = fitEnd(right);
  const cross = (long, end) => {
    const y = (long.a + long.b * end.a) / (1 - long.b * end.b);
    return toImage(end.a + end.b * y, y);
  };
  return [
    cross(topLine, leftLine),
    cross(topLine, rightLine),
    cross(bottomLine, rightLine),
    cross(bottomLine, leftLine),
  ];
}

const sameAnswer = (a, b) =>
  a.corners.every((p) => b.corners.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= SAME_ANSWER));

/**
 * Find the outline corners of one grave row, or of two rows back to back when the box holds both.
 *
 * `confident` means that no other outline in the box comes close. It is right far more often than
 * not, but a box around a part of a row can still give the whole row: corners are a suggestion
 * for a person to check.
 *
 * @param {{ data: Uint8Array, width: number, height: number }} image grey pixels, row-major
 * @param {{ x: number, y: number }[]} rough four points around the row, in order around the rectangle
 * @param {{ graveCount?: number | null, loose?: number }} [options]
 *   graveCount: graves in the row, when known. loose: how far outside the row the sides of the
 *   rough box usually lie, in pixels (a hand-dragged box by default; 0 for a box meant as exact)
 * @returns {{
 *   corners: { x: number, y: number }[],
 *   angleDeg: number,
 *   confidence: number,
 *   confident: boolean,
 *   reason?: string,
 * }} corners in order around the row; the rough points with zero confidence when no row is found
 */
export function findRowCorners(image, rough, options = {}) {
  if (!Array.isArray(rough) || rough.length !== 4) {
    throw new Error('rough must have four points');
  }
  const [xMin, xMax] = range(rough.map((p) => p.x));
  const [yMin, yMax] = range(rough.map((p) => p.y));
  const x0 = Math.floor(xMin) - PAD;
  const y0 = Math.floor(yMin) - PAD;
  const w = Math.ceil(xMax) + PAD - x0;
  const h = Math.ceil(yMax) + PAD - y0;
  // Failures give the rough box back as a zero-confidence suggestion, so the user can adjust it.
  const fail = (reason) => ({
    corners: rough.map((p) => ({ x: p.x, y: p.y })),
    angleDeg: 0,
    confidence: 0,
    confident: false,
    reason,
  });

  const box = rough.map((p) => ({ x: p.x - x0, y: p.y - y0 }));
  const ink = inkMap(image, x0, y0, w, h);
  const base = Math.atan2(box[1].y - box[0].y, box[1].x - box[0].x);
  const angle = findAngle(ink, w, h, box, base);
  if (angle === null) return fail('no lines inside the rectangle');

  // The row runs along the box's longer side; a nearly square box may hold it either way.
  const sideA = Math.hypot(box[1].x - box[0].x, box[1].y - box[0].y);
  const sideB = Math.hypot(box[3].x - box[0].x, box[3].y - box[0].y);
  const settings = {
    graveCount: options.graveCount ?? null,
    loose: options.loose ?? DRAG_LOOSE,
  };
  const outlines = [];
  if (sideA > sideB / 1.7) outlines.push(...findOutlines(ink, w, h, angle, box, settings));
  if (sideB > sideA / 1.7) {
    outlines.push(...findOutlines(ink, w, h, angle + Math.PI / 2, box, settings));
  }
  if (!outlines.length) return fail('no row outline inside the rectangle');
  outlines.sort((a, b) => b.score - a.score);
  const best = outlines[0];
  const next = outlines.find((o) => !sameAnswer(best, o));
  const lead = next ? best.score - next.score : 9;
  const needed = settings.graveCount > 1 ? LEAD_WITH_COUNT : LEAD;
  return {
    corners: refine(best).map((p) => ({ x: p.x + x0, y: p.y + y0 })),
    angleDeg: angle / DEG,
    confidence: clamp01(lead / (2 * needed)),
    confident: lead > needed && best.score > MIN_SCORE,
  };
}
