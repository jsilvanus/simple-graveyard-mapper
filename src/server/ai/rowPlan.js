/**
 * Planner for MCP runs in which every grave row is read whole in one image.
 * Pure geometry, no I/O. Stages: find (coarse half-size images that show roughly
 * where the rows are), read (full-size images around each row), check (ink that no
 * read image showed), then wider images for rows still cut at an edge.
 *
 * Crops are { x, y, width, height, scale } in background pixels. The image sent is
 * width * scale by height * scale. Rows stored by the AI are always in unscaled
 * crop pixels, so the caller divides an answer by `scale` before storing it.
 */

/** Largest sent image, long side, in pixels. */
export const SENT_LONG_PX = 1500;
/** Largest sent image, short side, in pixels. */
export const SENT_SHORT_PX = 760;
/** Largest sent image, in 28 px patches. */
export const SENT_PATCHES = 1450;
/** Largest group area sent, in pixels. */
export const SENT_AREA_PX = 410_000;
const PATCH_PX = 28;
const DARK_LEVEL = 128;
/** Margin added around a row's box in a read image, in background pixels. */
export const READ_MARGIN_PX = 60;
/** Most rows in one read image. */
export const READ_MAX_ROWS = 4;
/** A corner this close to an image edge counts as cut. */
export const CUT_EDGE_PX = 5;
/** Find images: size, overlap and scale. */
export const FIND_PX = 1520;
export const FIND_OVERLAP_PX = 640;
export const FIND_SCALE = 0.5;
/** Ink cells: size and how many dark pixels a cell needs. */
export const INK_CELL_PX = 40;
export const INK_MIN_DARK = 30;
/** Today's overlapping crops, used to cover leftover ink. */
export const CHECK_PX = 640;
export const CHECK_OVERLAP_PX = 64;
/** Wider images: at least this far, and at most this many rounds per row. */
export const WIDER_MIN_PX = 300;
export const WIDER_MAX_ROUNDS = 3;
/** The run's image limit (same as MCP_MAX_CROPS in mcpRun.js). */
export const DEFAULT_MAX_CROPS = 150;

/** Starts of tiles along one axis, the last one ending at the span's end. */
function axisStarts(length, size, overlap) {
  if (length <= size) return [0];
  const step = size - overlap;
  const starts = [];
  for (let s = 0; s + size < length; s += step) starts.push(s);
  starts.push(length - size);
  return starts;
}

/** Bounding box of corner points, { minX, minY, maxX, maxY }. */
export function boxOf(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Scale so that a w x h image meets every sent-image limit; never above 1. */
export function scaleFor(w, h) {
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  return Math.min(
    1,
    SENT_LONG_PX / long,
    SENT_SHORT_PX / short,
    Math.sqrt(SENT_AREA_PX / (w * h)),
    Math.sqrt((SENT_PATCHES * PATCH_PX * PATCH_PX) / (w * h)),
  );
}

function makeCrop(x, y, w, h, scale = scaleFor(w, h)) {
  return { x, y, width: w, height: h, scale };
}

/**
 * Coarse images covering the section, each at FIND_SCALE. Only tiles that meet the
 * section are kept.
 *
 * @param {{x:number,y:number,width:number,height:number}} rect section, background px
 * @param {{width:number,height:number}} picture whole background
 */
export function findCrops(rect, picture) {
  // Tiles cover the section itself (clipped to the picture), so a section of about 2400 x 1500
  // px needs 2 x 1 tiles, not the tiles of a grid over the whole map that happen to touch it.
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(picture.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(picture.height, Math.ceil(rect.y + rect.height));
  const xs = axisStarts(x1 - x0, FIND_PX, FIND_OVERLAP_PX).map((s) => x0 + s);
  const ys = axisStarts(y1 - y0, FIND_PX, FIND_OVERLAP_PX).map((s) => y0 + s);
  const out = [];
  for (const y of ys) {
    for (const x of xs) {
      const w = Math.min(FIND_PX, picture.width - x);
      const h = Math.min(FIND_PX, picture.height - y);
      if (w > 0 && h > 0) out.push({ ...makeCrop(x, y, w, h, FIND_SCALE), kind: 'find' });
    }
  }
  return out;
}

/** Whether a box (with margin) would be sent without scaling. */
function fitsWhole(box) {
  return scaleFor(box.maxX - box.minX, box.maxY - box.minY) === 1;
}

/** The read image for a box, with the margin, clipped to the picture. */
function readCropOf(box, picture) {
  const x0 = Math.max(0, Math.floor(box.minX - READ_MARGIN_PX));
  const y0 = Math.max(0, Math.floor(box.minY - READ_MARGIN_PX));
  const x1 = Math.min(picture.width, Math.ceil(box.maxX + READ_MARGIN_PX));
  const y1 = Math.min(picture.height, Math.ceil(box.maxY + READ_MARGIN_PX));
  return makeCrop(x0, y0, x1 - x0, y1 - y0);
}

/**
 * One read image per group of rows. Rows are grouped greedily, up to READ_MAX_ROWS,
 * while the group still fits without scaling. A row too big to fit whole on its own
 * is scaled down, never cut.
 *
 * @param {Array<{id:string, corners:Array<{x:number,y:number}>}>} targets rough rows
 * @param {{width:number,height:number}} picture
 */
export function readCrops(targets, picture) {
  const sorted = [...targets].sort((a, b) => {
    const ba = boxOf(a.corners);
    const bb = boxOf(b.corners);
    return ba.minY - bb.minY || ba.minX - bb.minX;
  });
  const groups = [];
  let current = null;
  for (const t of sorted) {
    const box = boxOf(t.corners);
    if (current) {
      const merged = {
        minX: Math.min(current.box.minX, box.minX),
        minY: Math.min(current.box.minY, box.minY),
        maxX: Math.max(current.box.maxX, box.maxX),
        maxY: Math.max(current.box.maxY, box.maxY),
      };
      if (current.rows.length < READ_MAX_ROWS && fitsWhole(readBoxOf(merged))) {
        current.rows.push(t);
        current.box = merged;
        continue;
      }
    }
    current = { rows: [t], box: { ...box } };
    groups.push(current);
  }
  return groups.map((g) => ({ ...readCropOf(g.box, picture), kind: 'read' }));
}

/** A box grown by the margin, used to test whether a group fits. */
function readBoxOf(box) {
  return {
    minX: box.minX - READ_MARGIN_PX,
    minY: box.minY - READ_MARGIN_PX,
    maxX: box.maxX + READ_MARGIN_PX,
    maxY: box.maxY + READ_MARGIN_PX,
  };
}

/** Whether a row sits cut at an image edge, or is marked cut by the AI. */
export function isCut(row, crop, picture) {
  if (row.cut_off === true) return true;
  const right = crop.x + crop.width;
  const bottom = crop.y + crop.height;
  return row.corners.some((p) => {
    if (crop.x > 0 && p.x - crop.x <= CUT_EDGE_PX) return true;
    if (right < picture.width && right - p.x <= CUT_EDGE_PX) return true;
    if (crop.y > 0 && p.y - crop.y <= CUT_EDGE_PX) return true;
    if (bottom < picture.height && bottom - p.y <= CUT_EDGE_PX) return true;
    return false;
  });
}

/**
 * A wider image for a cut row: each side the row reaches is extended by half the
 * row's length, at least WIDER_MIN_PX, up to the picture's edge. Null if nothing
 * can be extended.
 */
export function widerCrop(row, crop, picture) {
  const box = boxOf(row.corners);
  const len = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const grow = Math.max(WIDER_MIN_PX, Math.ceil(len / 2));
  let x0 = crop.x;
  let y0 = crop.y;
  let x1 = crop.x + crop.width;
  let y1 = crop.y + crop.height;
  // Grow only a side the row actually reaches (the same test as isCut). A margin test here
  // flipped on rounding and grew a crop by a whole side, which shrank its scale.
  if (box.minX - crop.x <= CUT_EDGE_PX && crop.x > 0) x0 = Math.max(0, crop.x - grow);
  if (crop.x + crop.width - box.maxX <= CUT_EDGE_PX && crop.x + crop.width < picture.width) {
    x1 = Math.min(picture.width, x1 + grow);
  }
  if (box.minY - crop.y <= CUT_EDGE_PX && crop.y > 0) y0 = Math.max(0, crop.y - grow);
  if (crop.y + crop.height - box.maxY <= CUT_EDGE_PX && crop.y + crop.height < picture.height) {
    y1 = Math.min(picture.height, y1 + grow);
  }
  if (x0 === crop.x && y0 === crop.y && x1 === crop.x + crop.width && y1 === crop.y + crop.height) {
    return null;
  }
  return makeCrop(x0, y0, x1 - x0, y1 - y0);
}

/** Whether a cell rectangle lies wholly inside a crop. */
function inside(cell, crop) {
  return (
    cell.x >= crop.x &&
    cell.y >= crop.y &&
    cell.x + cell.size <= crop.x + crop.width &&
    cell.y + cell.size <= crop.y + crop.height
  );
}

/**
 * Crops for dark ink that no read image showed. Ink is counted in INK_CELL_PX cells;
 * a cell with at least INK_MIN_DARK dark pixels that no covered image holds whole is
 * uncovered. Uncovered cells are covered greedily with today's CHECK_PX crops.
 *
 * @param {Array<{x:number,y:number}>} ink dark pixel positions, background px
 * @param {Array<{x:number,y:number,width:number,height:number}>} covered read crops
 * @param {{width:number,height:number}} picture
 */
export function checkCrops(ink, covered, picture) {
  const counts = new Map();
  for (const p of ink) {
    const key = `${Math.floor(p.x / INK_CELL_PX)},${Math.floor(p.y / INK_CELL_PX)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const cells = [...counts].map(([key, n]) => {
    const [cx, cy] = key.split(',').map(Number);
    return { x: cx * INK_CELL_PX, y: cy * INK_CELL_PX, n };
  });
  return checkCropsFromCells(cells, covered, picture);
}

/**
 * Ink cells of one rendered image whose origin is a multiple of INK_CELL_PX, so no
 * cell spans two images. Only cells with at least INK_MIN_DARK dark pixels are kept.
 *
 * @param {Buffer} gray one byte per pixel, 255 is white
 * @param {number} width
 * @param {number} height
 * @param {number} x0 background x of the image's left edge (a multiple of INK_CELL_PX)
 * @param {number} y0 background y of the image's top edge (a multiple of INK_CELL_PX)
 * @returns {Array<{x:number, y:number, n:number}>}
 */
export function inkCellsOf(gray, width, height, x0, y0) {
  const counts = new Map();
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      if (gray[row * width + col] >= DARK_LEVEL) continue;
      const cx = Math.floor((x0 + col) / INK_CELL_PX);
      const cy = Math.floor((y0 + row) / INK_CELL_PX);
      const key = `${cx},${cy}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const cells = [];
  for (const [key, n] of counts) {
    if (n < INK_MIN_DARK) continue;
    const [cx, cy] = key.split(',').map(Number);
    cells.push({ x: cx * INK_CELL_PX, y: cy * INK_CELL_PX, n });
  }
  return cells;
}

/** The same as checkCrops, from ink already counted in cells: [{x, y, n}] in background px. */
export function checkCropsFromCells(cells, covered, picture, limit = Infinity) {
  let uncovered = [];
  for (const c of cells) {
    if (c.n < INK_MIN_DARK) continue;
    const cell = { x: c.x, y: c.y, size: INK_CELL_PX };
    if (!covered.some((k) => inside(cell, k))) uncovered.push(cell);
  }
  // Only tiles that hold an uncovered cell are candidates. Tiling the whole picture here
  // cost seconds on a large map, and this runs while the run's row is locked.
  const xs = axisStarts(picture.width, CHECK_PX, CHECK_OVERLAP_PX);
  const ys = axisStarts(picture.height, CHECK_PX, CHECK_OVERLAP_PX);
  const candidates = new Map();
  for (const c of uncovered) {
    for (const y of ys) {
      if (!(y <= c.y && c.y < y + CHECK_PX)) continue;
      for (const x of xs) {
        if (!(x <= c.x && c.x < x + CHECK_PX)) continue;
        const key = `${x},${y}`;
        if (!candidates.has(key)) {
          candidates.set(
            key,
            makeCrop(
              x,
              y,
              Math.min(CHECK_PX, picture.width - x),
              Math.min(CHECK_PX, picture.height - y),
            ),
          );
        }
      }
    }
  }
  const tiles = [...candidates.values()];
  const out = [];
  while (uncovered.length > 0 && out.length < limit) {
    let best = null;
    let bestN = 0;
    for (const t of tiles) {
      const n = uncovered.filter((c) => inside(c, t)).length;
      if (n > bestN) {
        best = t;
        bestN = n;
      }
    }
    if (!best) break;
    out.push({ ...best, kind: 'check' });
    uncovered = uncovered.filter((c) => !inside(c, best));
  }
  return out;
}

/**
 * The next images for a run, after the answers so far.
 *
 * state: { section, picture, stage, crops, targets, rows, ink, rounds, maxCrops }
 *   stage: 'start' (no images yet), 'find' (find images answered), 'read' (read images
 *   answered), 'check' (check images answered), 'done'.
 *   crops: every image so far (read, check, wider, find). Images are only appended.
 *   targets: rough rows from the find answers; and new rows from later answers.
 *   rows: every known row ({id, corners, cut_off}).
 *   ink: dark pixel positions for the check stage.
 *   rounds: wider rounds already run.
 *
 * Returns { stage, add, done, budgetHit }. `add` is appended to crops.
 */
export function nextCrops(state) {
  const picture = state.picture;
  const maxCrops = state.maxCrops ?? DEFAULT_MAX_CROPS;
  const room = Math.max(0, maxCrops - state.crops.length);
  const finish = (stage, add, extra = {}) => {
    const cut = add.slice(0, room);
    return {
      stage,
      add: cut,
      done: stage === 'done' || cut.length === 0,
      budgetHit: add.length > room,
      ...extra,
    };
  };

  if (state.stage === 'start') {
    return finish('find', findCrops(state.section, picture));
  }
  if (state.stage === 'find') {
    return finish('read', readCrops(state.targets ?? [], picture));
  }
  if (state.stage === 'read') {
    const readImages = state.crops.filter((c) => c.kind === 'read');
    const check = state.inkCells
      ? checkCropsFromCells(state.inkCells, readImages, picture, room)
      : checkCrops(state.ink ?? [], readImages, picture);
    return finish('check', check);
  }
  if (state.stage === 'check') {
    const add = [];
    const records = Array.isArray(state.roundsByRow)
      ? state.roundsByRow.map((r) => ({ ...r }))
      : [];
    const images = state.crops.filter((c) => c.kind === 'read' || c.kind === 'wider');
    for (const row of state.rows ?? []) {
      const box = boxOf(row.corners);
      const near = images.filter((c) => overlapArea(box, c) > 0);
      if (near.length === 0) continue;
      const whole = near.some((c) => boxInside(box, c) && !isCut(row, c, picture));
      if (whole) continue;
      const record = matchRecord(records, row);
      if (record.n >= WIDER_MAX_ROUNDS) continue;
      // The newest crop wins a tie, so a row is widened from its latest image.
      const best = near.reduce((a, b) => (overlapArea(box, b) >= overlapArea(box, a) ? b : a));
      const wide = widerCrop(row, best, picture);
      if (!wide) continue;
      // The same image is never requested twice, even when two rows ask for it.
      const same = (c) =>
        c.x === wide.x && c.y === wide.y && c.width === wide.width && c.height === wide.height;
      if (state.crops.some(same) || add.some(same)) continue;
      add.push({ ...wide, kind: 'wider' });
      record.n += 1;
    }
    const fresh = readCrops(state.targets ?? [], picture);
    const all = [...add, ...fresh];
    if (all.length === 0) return finish('done', [], { roundsByRow: records });
    return finish('check', all, { roundsByRow: records });
  }
  return finish('done', []);
}

/**
 * Round counts are kept per row, not per id (ids renumber at a merge). A record holds a row's
 * centre, its box and its count. A row uses the record it overlaps most, or the nearest
 * centre within half its thickness (at least 15 px). Overlap keeps a row that grew after a
 * wider read on its record; the thickness, not the box side, keeps a tilted row from
 * matching a neighbour. Returns the record for this row, adding one when none is near.
 */
function matchRecord(records, row) {
  const xs = row.corners.map((p) => p.x);
  const ys = row.corners.map((p) => p.y);
  const box = {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const thickness = quadThickness(row.corners);
  const tolerance = Math.max(15, thickness / 2);
  // The row's normal: perpendicular to its longest side.
  let longestEdge = { len: -1, dx: 1, dy: 0 };
  for (let i = 0; i < row.corners.length; i++) {
    const a = row.corners[i];
    const b = row.corners[(i + 1) % row.corners.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > longestEdge.len)
      longestEdge = { len, dx: (b.x - a.x) / (len || 1), dy: (b.y - a.y) / (len || 1) };
  }
  const normal = { x: -longestEdge.dy, y: longestEdge.dx };
  let best = null;
  let bestScore = 0;
  for (const r of records) {
    const overlap =
      Math.max(0, Math.min(r.maxX, box.maxX) - Math.max(r.minX, box.minX)) *
      Math.max(0, Math.min(r.maxY, box.maxY) - Math.max(r.minY, box.minY));
    const smaller = Math.min(
      (r.maxX - r.minX) * (r.maxY - r.minY),
      (box.maxX - box.minX) * (box.maxY - box.minY),
    );
    // The distance across the row (along its normal), so a neighbour on the same tilt, one
    // row-width away, is not taken for this row. Growth along the row is allowed.
    const across = Math.abs((r.cx - cx) * normal.x + (r.cy - cy) * normal.y);
    const sameBand = across <= tolerance && overlap > 0;
    const score = sameBand ? (smaller > 0 ? overlap / smaller : 0) + 0.01 : 0;
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  const record = best ?? { cx, cy, n: 0, ...box };
  if (!best) records.push(record);
  // Follow the row: the record takes its latest box.
  Object.assign(record, { cx, cy, ...box });
  return record;
}

/** The thickness of a quadrilateral: its area over its longest side. */
function quadThickness(corners) {
  let twice = 0;
  let longest = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    twice += a.x * b.y - b.x * a.y;
    longest = Math.max(longest, Math.hypot(b.x - a.x, b.y - a.y));
  }
  return longest > 0 ? Math.abs(twice) / 2 / longest : 0;
}

function boxInside(box, crop) {
  return (
    box.minX >= crop.x &&
    box.minY >= crop.y &&
    box.maxX <= crop.x + crop.width &&
    box.maxY <= crop.y + crop.height
  );
}

/** Area of the part of a box that lies inside a crop. */
function overlapArea(box, crop) {
  const w = Math.min(box.maxX, crop.x + crop.width) - Math.max(box.minX, crop.x);
  const h = Math.min(box.maxY, crop.y + crop.height) - Math.max(box.minY, crop.y);
  return w > 0 && h > 0 ? w * h : 0;
}
