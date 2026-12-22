/**
 * Corner finder for one grave row. Pure: it works on a grey image in Node or the browser.
 *
 * Input: a grey image and a rough four-point rectangle drawn around the row. Output: the four
 * corners of the row's outline in image pixels, the row angle, and a confidence.
 *
 * Method:
 * 1. The row's angle is the one where the ink profile across the rectangle varies most (the
 *    outline's top and bottom edges make peaks). The search starts from the rectangle's long side.
 * 2. In row coordinates, each outer edge is searched in a window around its rough position.
 *    Each edge is cut into segments; in each segment the darkest line is found (sub-pixel).
 * 3. Each edge is a least-squares line, with outliers removed. The corners are where the
 *    fitted lines meet.
 * 4. Confidence is the weakest edge: its contrast, how many segments agreed, and how well the
 *    line fits. A low confidence means the suggestion should be shown, not applied.
 */

const SEGMENTS = 8;
const MIN_SHARE = 0.45;
const PEAK_SHARE = 0.35;
const RMS_OK = 1.0;
const CONFIDENT = 0.6;

/** Otsu threshold for the pixels inside a box. */
export function otsuThreshold(data, width, height, box) {
  const hist = new Uint32Array(256);
  const x0 = Math.max(0, Math.floor(box.x0));
  const x1 = Math.min(width - 1, Math.ceil(box.x1));
  const y0 = Math.max(0, Math.floor(box.y0));
  const y1 = Math.min(height - 1, Math.ceil(box.y1));
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      hist[data[y * width + x]]++;
      total++;
    }
  }
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let thr = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      thr = i;
    }
  }
  return thr;
}

const dot = (p, q) => p.x * q.x + p.y * q.y;
const sub = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
const toImage = (X, Y, u, v) => ({ x: X * u.x + Y * v.x, y: X * u.y + Y * v.y });

/** Intersection of two lines given as point + direction. */
function intersect(a, b) {
  const cross = (p, q) => p.x * q.y - p.y * q.x;
  const d = cross(a.dir, b.dir);
  if (Math.abs(d) < 1e-9) return null;
  const t = cross(sub(b.point, a.point), b.dir) / d;
  return { x: a.point.x + t * a.dir.x, y: a.point.y + t * a.dir.y };
}

/** Least-squares line t -> v with outliers removed. */
function fitLine(points, minShare) {
  let kept = points.filter((p) => p.share >= minShare);
  if (kept.length < 2 && minShare > PEAK_SHARE) return fitLine(points, PEAK_SHARE);
  let fit = null;
  for (let pass = 0; pass < 3; pass++) {
    if (kept.length < 2) return { a: 0, b: 0, rms: Infinity, kept, ok: false };
    const n = kept.length;
    const mt = kept.reduce((s, p) => s + p.t, 0) / n;
    const mv = kept.reduce((s, p) => s + p.v, 0) / n;
    let stt = 0;
    let stv = 0;
    for (const p of kept) {
      stt += (p.t - mt) * (p.t - mt);
      stv += (p.t - mt) * (p.v - mv);
    }
    const b = stt > 0 ? stv / stt : 0;
    const a = mv - b * mt;
    const resid = kept.map((p) => p.v - (a + b * p.t));
    const rms = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / n);
    fit = { a, b, rms, kept, ok: true };
    const next = kept.filter((p, i) => Math.abs(resid[i]) <= Math.max(1.5, 2.5 * rms));
    if (next.length === kept.length) break;
    kept = next;
  }
  return fit;
}

/** Sub-pixel position of the peak at index i (parabolic). */
function subPixel(vals, i) {
  if (i <= 0 || i >= vals.length - 1) return i;
  const denom = vals[i - 1] - 2 * vals[i] + vals[i + 1];
  if (Math.abs(denom) < 1e-9) return i;
  return i + (0.5 * (vals[i - 1] - vals[i + 1])) / denom;
}

/**
 * Score an angle: the sharpness of the ink profile across the rough rectangle. A good angle
 * lines the outline's top and bottom edges up, so the profile has sharp steps.
 */
function angleScore(ink, poly, angle) {
  const u = { x: Math.cos(angle), y: Math.sin(angle) };
  const v = { x: -Math.sin(angle), y: Math.cos(angle) };
  const X = poly.map((p) => dot(p, u));
  const Y = poly.map((p) => dot(p, v));
  const x0 = Math.min(...X);
  const x1 = Math.max(...X);
  const y0 = Math.min(...Y);
  const y1 = Math.max(...Y);
  const xa = x0 + 0.15 * (x1 - x0);
  const xb = x1 - 0.15 * (x1 - x0);
  const prof = [];
  for (let Yc = y0; Yc <= y1; Yc += 1) {
    let s = 0;
    let n = 0;
    for (let Xc = xa; Xc <= xb; Xc += 2) {
      const p = toImage(Xc, Yc, u, v);
      s += ink(p.x, p.y);
      n++;
    }
    prof.push(n ? s / n : 0);
  }
  // Sharp edges give large steps between neighbouring rows; smeared edges give small ones.
  let score = 0;
  for (let i = 1; i < prof.length; i++) {
    const d = prof[i] - prof[i - 1];
    score += d * d;
  }
  // Per row, so a longer profile (a tilted box) does not score higher.
  return prof.length > 1 ? score / prof.length : 0;
}

/**
 * The row's two ends from the regular spacing of its vertical lines. The column profile has a
 * peak at each divider and at each end. The longest run of peaks with near-equal gaps is the
 * row; its first and last peaks are the ends.
 *
 * @param {{ X: number, share: number }[]} profile ink share per column, across the box
 * @param {number} minShare
 * @returns {{ left: number, right: number, gap: number, count: number } | null}
 */
export function findEndsByPattern(profile, minShare) {
  // A line is a run of columns above the threshold; its centre is the line, its share the peak.
  let lines = [];
  let run = null;
  for (const p of profile) {
    if (p.share >= minShare) {
      if (!run) run = { sum: 0, n: 0, share: 0 };
      run.sum += p.X;
      run.n++;
      run.share = Math.max(run.share, p.share);
    } else if (run) {
      lines.push({ X: run.sum / run.n, share: run.share });
      run = null;
    }
  }
  if (run) lines.push({ X: run.sum / run.n, share: run.share });
  if (lines.length < 4) return null;
  const rawGaps = [];
  for (let i = 1; i < lines.length; i++) rawGaps.push(lines[i].X - lines[i - 1].X);
  const g = median(rawGaps);
  if (!(g > 0)) return null;
  // Small gaps are a second mark inside one line's neighbourhood (a tree symbol): keep the stronger.
  const peaks = [];
  for (const line of lines) {
    const last = peaks[peaks.length - 1];
    if (last && line.X - last.X < 0.6 * g) {
      if (line.share > last.share) peaks[peaks.length - 1] = line;
    } else peaks.push(line);
  }
  if (peaks.length < 4) return null;
  const gaps = [];
  for (let i = 1; i < peaks.length; i++) gaps.push(peaks[i].X - peaks[i - 1].X);
  const gg = median(gaps);
  const xs = peaks.map((p) => p.X);
  const pg = gg;
  const peaksX = xs;
  let best = null;
  for (let start = 0; start < peaksX.length; start++) {
    let end = start;
    // A gap of one spacing is the next divider; a gap of two spacings is one divider missed.
    while (end + 1 < peaksX.length) {
      const d = peaksX[end + 1] - peaksX[end];
      if (Math.abs(d - pg) <= 0.25 * pg || Math.abs(d - 2 * pg) <= 0.25 * pg) end++;
      else break;
    }
    const count = end - start + 1;
    if (count >= 4 && (!best || count > best.count)) {
      best = { left: peaksX[start], right: peaksX[end], gap: pg, count };
    }
  }
  return best;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Find the outline corners of one grave row.
 *
 * @param {{ data: Uint8Array, width: number, height: number }} image grey pixels, row-major
 * @param {{ x: number, y: number }[]} rough four points around the row, in order around the rectangle
 * @param {{ minShare?: number, margin?: number }} [options]
 * `confident` is a rough internal score, not a measure of accuracy: on 49 hand-drawn rows only 4
 * of the 12 confident results were within 10 px. It is never shown to a person as certainty. It is
 * one of the two checks chooseOutline makes before the corners are used (the other is the
 * tolerance), and the person always checks the corners on the map.
 *
 * @returns {{
 *   corners: ({ x: number, y: number }[] | null),
 *   angleDeg: number,
 *   confidence: number,
 *   confident: boolean,
 *   edges: Record<'top'|'bottom'|'left'|'right', { rms: number, contrast: number, accepted: number, total: number, displacement: number, score: number }> | null,
 *   reason?: string,
 * }} corners in top-left, top-right, bottom-right, bottom-left order
 */
export function findRowCorners(image, rough, options = {}) {
  const { data, width, height } = image;
  if (!Array.isArray(rough) || rough.length !== 4) {
    throw new Error('rough must have four points');
  }
  const xs = rough.map((p) => p.x);
  const ys = rough.map((p) => p.y);
  const box = {
    x0: Math.min(...xs) - 40,
    x1: Math.max(...xs) + 40,
    y0: Math.min(...ys) - 40,
    y1: Math.max(...ys) + 40,
  };
  const thr = otsuThreshold(data, width, height, box);
  const ink = (x, y) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= width || yi >= height) return 0;
    return data[yi * width + xi] <= thr ? 1 : 0;
  };
  // Failures give the rough box back as a zero-confidence suggestion, so the user can adjust it.
  const fail = (reason) => ({
    corners: rough.map((p) => ({ x: p.x, y: p.y })),
    angleDeg: 0,
    confidence: 0,
    confident: false,
    edges: null,
    reason,
  });

  // 1. Angle: the rectangle's longer side, then the best angle within 45 degrees of it.
  const e1 = sub(rough[1], rough[0]);
  const e2 = sub(rough[3], rough[0]);
  const longSide = Math.hypot(e1.x, e1.y) >= Math.hypot(e2.x, e2.y) ? e1 : e2;
  const base = Math.atan2(longSide.y, longSide.x);
  let best = { angle: base, score: -1 };
  for (let d = -45; d <= 45; d += 1) {
    const a = base + (d * Math.PI) / 180;
    const s = angleScore(ink, rough, a);
    if (s > best.score) best = { angle: a, score: s };
  }
  for (let d = -1; d <= 1; d += 0.1) {
    const a = best.angle + (d * Math.PI) / 180;
    const s = angleScore(ink, rough, a);
    if (s > best.score) best = { angle: a, score: s };
  }
  if (!(best.score > 0)) return fail('no outline contrast inside the rectangle');

  // 2. Row coordinates: X along the row, Y across it.
  const u = { x: Math.cos(best.angle), y: Math.sin(best.angle) };
  const v = { x: -Math.sin(best.angle), y: Math.cos(best.angle) };
  const X = rough.map((p) => dot(p, u));
  const Y = rough.map((p) => dot(p, v));
  const X0 = Math.min(...X);
  const X1 = Math.max(...X);
  const Y0 = Math.min(...Y);
  const Y1 = Math.max(...Y);
  // A rough box drawn around a slanted row is wider than the row in row coordinates,
  // so the search window must cover that excess.
  const minShare = options.minShare ?? MIN_SHARE;
  const inkRC = (Xc, Yc) => {
    const p = toImage(Xc, Yc, u, v);
    return ink(p.x, p.y);
  };

  // Top and bottom edges: for each X segment, the darkest Y within the window.
  const horizontal = (yRough, margin) => {
    const pts = [];
    const segLen = (X1 - X0) / SEGMENTS;
    for (let s = 0; s < SEGMENTS; s++) {
      const xa = X0 + s * segLen + 0.1 * segLen;
      const xb = X0 + (s + 1) * segLen - 0.1 * segLen;
      const yRange = [];
      for (let Yc = yRough - margin; Yc <= yRough + margin; Yc += 1) {
        let sum = 0;
        let n = 0;
        for (let Xc = xa; Xc <= xb; Xc += 1) {
          sum += inkRC(Xc, Yc);
          n++;
        }
        yRange.push({ Yc, share: n ? sum / n : 0 });
      }
      let bi = 0;
      for (let i = 1; i < yRange.length; i++) {
        const score = (i) => yRange[i].share - 0.03 * Math.abs(yRange[i].Yc - yRough);
        if (score(i) > score(bi)) bi = i;
      }
      const shares = yRange.map((r) => r.share);
      const sub_ = yRange[0].Yc + subPixel(shares, bi);
      pts.push({ t: (xa + xb) / 2, v: sub_, share: shares[bi] });
    }
    return pts;
  };

  // Left and right edges: for each Y segment, the darkest X within the window.
  const vertical = (xRough, yFrom, yTo, margin) => {
    const pts = [];
    const segLen = (yTo - yFrom) / SEGMENTS;
    for (let s = 0; s < SEGMENTS; s++) {
      const ya = yFrom + s * segLen + 0.1 * segLen;
      const yb = yFrom + (s + 1) * segLen - 0.1 * segLen;
      const xRange = [];
      for (let Xc = xRough - margin; Xc <= xRough + margin; Xc += 1) {
        let sum = 0;
        let n = 0;
        for (let Yc = ya; Yc <= yb; Yc += 1) {
          sum += inkRC(Xc, Yc);
          n++;
        }
        xRange.push({ Xc, share: n ? sum / n : 0 });
      }
      let bi = 0;
      for (let i = 1; i < xRange.length; i++) {
        const score = (i) => xRange[i].share - 0.03 * Math.abs(xRange[i].Xc - xRough);
        if (score(i) > score(bi)) bi = i;
      }
      const shares = xRange.map((r) => r.share);
      const subX = xRange[0].Xc + subPixel(shares, bi);
      pts.push({ t: (ya + yb) / 2, v: subX, share: shares[bi] });
    }
    return pts;
  };

  // Top and bottom are chosen together: a rough box can cut into a neighbouring row, whose
  // outline is also a pair of horizontal lines. The pair whose middle is nearest the box centre
  // and whose lines are strongest is the row.
  const profile = [];
  // The rough box may sit slightly inside the row, so the search reaches past its edges.
  const reach = 2 + 0.25 * (Y1 - Y0);
  for (let Yc = Y0 - reach; Yc <= Y1 + reach; Yc += 1) {
    let sum = 0;
    let n = 0;
    for (let Xc = X0; Xc <= X1; Xc += 1) {
      sum += inkRC(Xc, Yc);
      n++;
    }
    profile.push({ Yc, share: n ? sum / n : 0 });
  }
  const centreY = (Y0 + Y1) / 2;
  // Adjacent peaks only: no other strong line between the pair, so a row's top and bottom are
  // neighbours in the profile. Among those, the pair whose middle is nearest the box centre wins.
  // Strong peaks first; faint peaks only if no strong pair exists (a faint outline edge).
  let pair = null;
  for (const threshold of [MIN_SHARE, PEAK_SHARE]) {
    const peaks = [];
    for (let i = 1; i < profile.length - 1; i++) {
      const p = profile[i];
      if (
        p.share >= threshold &&
        p.share >= profile[i - 1].share &&
        p.share >= profile[i + 1].share
      ) {
        peaks.push(p);
      }
    }
    for (let i = 0; i < peaks.length; i++) {
      for (let j = i + 1; j < peaks.length; j++) {
        const t = peaks[i];
        const b = peaks[j];
        if (b.Yc - t.Yc < 12) continue;
        if (j > i + 1) break;
        const dist = Math.abs((t.Yc + b.Yc) / 2 - centreY);
        if (!pair || dist < pair.dist) pair = { t: t.Yc, b: b.Yc, dist };
      }
    }
    if (pair) break;
  }
  if (!pair) return fail('no pair of horizontal lines inside the box');
  const topFit = fitLine(horizontal(pair.t, 3), minShare);
  const bottomFit = fitLine(horizontal(pair.b, 3), minShare);
  if (!topFit.ok || !bottomFit.ok) return fail('top or bottom edge not found');
  // Vertical edges: the ends are where the regular spacing of the row's vertical lines starts
  // and stops. Between the top and bottom lines, with a margin from each.
  const xm = (X0 + X1) / 2;
  const topMid = topFit.a + topFit.b * xm;
  const botMid = bottomFit.a + bottomFit.b * xm;
  const yFrom = Math.min(topMid, botMid) + 0.2 * Math.abs(botMid - topMid);
  const yTo = Math.max(topMid, botMid) - 0.2 * Math.abs(botMid - topMid);
  const ym = (yFrom + yTo) / 2;
  const columns = [];
  for (let Xc = X0 - 40; Xc <= X1 + 40; Xc += 1) {
    let sum = 0;
    let n = 0;
    for (let Yc = yFrom; Yc <= yTo; Yc += 1) {
      sum += inkRC(Xc, Yc);
      n++;
    }
    columns.push({ X: Xc, share: n ? sum / n : 0 });
  }
  const ends = findEndsByPattern(columns, 0.3);
  if (!ends) return fail('no regular row of vertical lines');
  const leftFit = fitLine(vertical(ends.left, yFrom, yTo, 3), minShare);
  const rightFit = fitLine(vertical(ends.right, yFrom, yTo, 3), minShare);
  if (!leftFit.ok || !rightFit.ok) return fail('left or right edge not found');

  // 3. Corners from the fitted lines.
  const hLine = (f) => ({ point: { x: 0, y: f.a }, dir: { x: 1, y: f.b } });
  const vLine = (f) => ({ point: { x: f.a, y: 0 }, dir: { x: f.b, y: 1 } });
  const tl = intersect(hLine(topFit), vLine(leftFit));
  const tr = intersect(hLine(topFit), vLine(rightFit));
  const br = intersect(hLine(bottomFit), vLine(rightFit));
  const bl = intersect(hLine(bottomFit), vLine(leftFit));
  if (!tl || !tr || !br || !bl) return fail('edges are parallel');
  const corners = [tl, tr, br, bl].map((p) => toImage(p.x, p.y, u, v));

  // 4. Confidence: the weakest edge.
  const edgeMetrics = (fit, total, rough_) => {
    const contrast = fit.kept.length
      ? fit.kept.reduce((s, p) => s + p.share, 0) / fit.kept.length
      : 0;
    const frac = total ? fit.kept.length / total : 0;
    const contrastScore = Math.min(1, Math.max(0, (contrast - 0.35) / 0.4));
    const fracScore = Math.min(1, frac / 0.7);
    const rmsScore = fit.rms <= RMS_OK ? 1 : fit.rms <= 2 ? 0.6 : 0.2;
    const displacement = Math.abs(fit.a + fit.b * rough_.t - rough_.v);
    const edgeAtMargin = 1;
    return {
      rms: fit.rms,
      contrast,
      accepted: fit.kept.length,
      total,
      displacement,
      score: contrastScore * fracScore * rmsScore * edgeAtMargin,
    };
  };
  // The regular run of lines must cover most of the rough box; a shorter run means the ends
  // may be inside the row, so the ends' confidence is capped.
  const coverage = (ends.right - ends.left) / (X1 - X0);
  const coverageScore = Math.min(1, Math.max(0, (coverage - 0.5) / 0.4));
  const edges = {
    top: edgeMetrics(topFit, SEGMENTS, { t: xm, v: pair.t }),
    bottom: edgeMetrics(bottomFit, SEGMENTS, { t: xm, v: pair.b }),
    left: edgeMetrics(leftFit, SEGMENTS, { t: ym, v: ends.left }),
    right: edgeMetrics(rightFit, SEGMENTS, { t: ym, v: ends.right }),
  };
  edges.left.score *= coverageScore;
  edges.right.score *= coverageScore;
  const confidence = Math.min(
    edges.top.score,
    edges.bottom.score,
    edges.left.score,
    edges.right.score,
  );
  return {
    corners,
    angleDeg: (best.angle * 180) / Math.PI,
    confidence,
    confident: confidence >= CONFIDENT,
    edges,
  };
}
