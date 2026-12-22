/**
 * Joins the rows that several overlapping crops report for the same grave row.
 * Pure: no I/O, so every rule is tested directly.
 *
 * Two rows are the same when they share at least 60 % of the smaller box and
 * their angles differ by at most 10 degrees. Two rows that share a long side
 * are different rows and are kept apart by the overlap test.
 */

/** Share of the smaller box that two boxes must have in common to be one row. */
const SAME_ROW_SHARE = 0.6;
const SAME_ROW_ANGLE_DEG = 10;
const CERTAINTY_RANK = { low: 0, medium: 1, high: 2 };

/**
 * @typedef {{ x0: number, y0: number, x1: number, y1: number }} Rect
 * @typedef {{
 *   box: [number, number, number, number],
 *   angle_deg: number,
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
 *   rect: Rect,
 *   angle_deg: number,
 *   graves: number | null,
 *   label: string | null,
 *   number_low: number | null,
 *   number_high: number | null,
 *   first_grave: string,
 *   certainty: string,
 *   cut_off: boolean,
 * }} Suggestion
 */

/** @param {[number, number, number, number]} box */
const areaOf = (box) => (box[2] - box[0]) * (box[3] - box[1]);

/** @param {[number, number, number, number]} a @param {[number, number, number, number]} b */
function intersectionOf(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Angle difference on a line: 170 and -10 differ by 0. */
function angleGap(a, b) {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
}

/**
 * Two cut-off rows are one row when their centres lie on one line along the
 * mean angle, within half the thinner box.
 *
 * @param {Item} a @param {Item} b
 */
function collinear(a, b) {
  const theta = ((a.row.angle_deg + b.row.angle_deg) / 2) * (Math.PI / 180);
  const ax = (a.box[0] + a.box[2]) / 2;
  const ay = (a.box[1] + a.box[3]) / 2;
  const bx = (b.box[0] + b.box[2]) / 2;
  const by = (b.box[1] + b.box[3]) / 2;
  // Distance of b's centre from the line through a's centre with direction theta.
  const across = Math.abs(-(bx - ax) * Math.sin(theta) + (by - ay) * Math.cos(theta));
  const thinner = Math.min(thickness(a.box), thickness(b.box));
  return across <= thinner / 2;
}

/** @param {[number, number, number, number]} box */
const thickness = (box) => Math.min(box[2] - box[0], box[3] - box[1]);

/**
 * @typedef {{ crop: number, row: CropRow, box: [number, number, number, number] }} Item
 */

/**
 * Whether two items from different crops are the same row.
 *
 * @param {Item} a @param {Item} b
 */
function sameRow(a, b) {
  if (a.crop === b.crop) return false;
  const share = intersectionOf(a.box, b.box) / Math.min(areaOf(a.box), areaOf(b.box));
  if (share < SAME_ROW_SHARE) return false;
  if (angleGap(a.row.angle_deg, b.row.angle_deg) > SAME_ROW_ANGLE_DEG) return false;
  if (a.row.cut_off && b.row.cut_off) return collinear(a, b);
  return true;
}

/**
 * Keeps the better of two sightings of one row: a row that is not cut off wins,
 * then the higher certainty, then the larger box.
 *
 * @param {Item} a @param {Item} b
 */
function better(a, b) {
  if (a.row.cut_off !== b.row.cut_off) return a.row.cut_off ? b : a;
  const rank = CERTAINTY_RANK[b.row.certainty] - CERTAINTY_RANK[a.row.certainty];
  if (rank !== 0) return rank > 0 ? b : a;
  return areaOf(b.box) > areaOf(a.box) ? b : a;
}

/**
 * Joins two cut-off sightings of one row into one row that is still cut off.
 * Its count is unknown, so it is null.
 *
 * @param {Item} a @param {Item} b
 * @returns {Item}
 */
function join(a, b) {
  const box = /** @type {[number, number, number, number]} */ ([
    Math.min(a.box[0], b.box[0]),
    Math.min(a.box[1], b.box[1]),
    Math.max(a.box[2], b.box[2]),
    Math.max(a.box[3], b.box[3]),
  ]);
  const lows = [a.row.number_low, b.row.number_low].filter((n) => n !== null);
  const highs = [a.row.number_high, b.row.number_high].filter((n) => n !== null);
  const certainty =
    CERTAINTY_RANK[a.row.certainty] <= CERTAINTY_RANK[b.row.certainty]
      ? a.row.certainty
      : b.row.certainty;
  return {
    crop: a.crop,
    box,
    row: {
      ...a.row,
      box,
      graves: null,
      label: a.row.label ?? b.row.label,
      number_low: lows.length > 0 ? Math.min(...lows) : null,
      number_high: highs.length > 0 ? Math.max(...highs) : null,
      first_grave: a.row.first_grave === b.row.first_grave ? a.row.first_grave : 'unknown',
      certainty,
      cut_off: true,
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
  const box = /** @type {[number, number, number, number]} */ ([
    row.box[0] + crop.x,
    row.box[1] + crop.y,
    row.box[2] + crop.x,
    row.box[3] + crop.y,
  ]);
  return { crop: index, box, row: { ...row, box } };
}

/**
 * Merges the rows of all crops into suggestions, sorted top to bottom and then
 * left to right. A join gives graves null, since the count of a cut-off row is
 * not known.
 *
 * @param {{ crop: { x: number, y: number }, rows: CropRow[] }[]} results one entry per crop, in crop order
 * @returns {Suggestion[]}
 */
export function mergeCropResults(results) {
  /** @type {Item[]} */
  const kept = [];
  results.forEach((result, index) => {
    for (const row of result.rows) {
      const item = toBackground(row, result.crop, index);
      const at = kept.findIndex((other) => sameRow(other, item));
      if (at === -1) {
        kept.push(item);
        continue;
      }
      const other = kept[at];
      kept[at] = other.row.cut_off && item.row.cut_off ? join(other, item) : better(other, item);
    }
  });

  const sorted = kept
    .map((item) => item.row)
    .sort((a, b) => {
      const ay = (a.box[1] + a.box[3]) / 2;
      const by = (b.box[1] + b.box[3]) / 2;
      if (ay !== by) return ay - by;
      return (a.box[0] + a.box[2]) / 2 - (b.box[0] + b.box[2]) / 2;
    });

  return sorted.map((row, i) => ({
    id: `r${i + 1}`,
    rect: { x0: row.box[0], y0: row.box[1], x1: row.box[2], y1: row.box[3] },
    angle_deg: row.angle_deg,
    graves: row.graves,
    label: row.label,
    number_low: row.number_low,
    number_high: row.number_high,
    first_grave: row.first_grave,
    certainty: row.certainty,
    cut_off: row.cut_off,
  }));
}
