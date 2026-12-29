/**
 * Pure parts of the agent runs: the run key, the schema of the known rows the
 * admin page sends, the known rows of one crop, and the progress a run shows.
 * No I/O here; the database steps are in agentRuns.js.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const AGENT_KEY_PREFIX = 'sgm_';
/** A key is valid this long after it was issued. */
export const AGENT_KEY_TTL_MS = 24 * 60 * 60 * 1000;
/** Most crops one agent run may have. */
export const MAX_AGENT_CROPS = 200;
/** Most known rows one run may carry. */
export const MAX_KNOWN_ROWS = 1000;
const COORD_MAX = 200_000;

/** The key: the prefix and 32 random bytes in base64url. Only its hash is stored. */
const KEY_PATTERN = /^sgm_[A-Za-z0-9_-]{43}$/;

/** @returns {string} a new key for one run */
export function newAgentKey() {
  return AGENT_KEY_PREFIX + randomBytes(32).toString('base64url');
}

/** @param {string} key @returns {string} hex SHA-256 of the key, the only form stored */
export function hashAgentKey(key) {
  return createHash('sha256').update(key).digest('hex');
}

/**
 * Whether a key is the one whose hash is stored. Compared in constant time.
 *
 * @param {string} key
 * @param {string | null} storedHash
 */
export function keyMatches(key, storedHash) {
  if (typeof key !== 'string' || typeof storedHash !== 'string') return false;
  const given = Buffer.from(hashAgentKey(key), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

/**
 * The key from an Authorization header, or null when the header is not a bearer
 * with a key of the right shape.
 *
 * @param {string | undefined} header
 * @returns {string | null}
 */
export function bearerKey(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const key = header.slice('Bearer '.length);
  return KEY_PATTERN.test(key) ? key : null;
}

const coord = z.number().min(-COORD_MAX).max(COORD_MAX);
/** One known row of the map: its own outline in background pixels. Nothing else is accepted: no names. */
export const knownRowSchema = z
  .object({
    section: z.string().max(20).nullable(),
    label: z.string().max(20).nullable(),
    outline: z
      .array(z.tuple([coord, coord]))
      .min(3)
      .max(24),
  })
  .strict();
export const knownRowsSchema = z.array(knownRowSchema).max(MAX_KNOWN_ROWS);

/**
 * Whether a polygon meets a rectangle: a vertex or a crossing edge inside it, or the rectangle
 * lying inside the polygon.
 *
 * @param {[number, number][]} outline
 * @param {{ x: number, y: number, width: number, height: number }} rect
 */
export function outlineMeets(outline, rect) {
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  const inside = ([x, y]) => x > x0 && x < x1 && y > y0 && y < y1;
  if (outline.some(inside)) return true;
  for (let i = 0; i < outline.length; i += 1) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    if (segmentMeetsRect(a, b, { x0, y0, x1, y1 })) return true;
  }
  return pointInPolygon([(x0 + x1) / 2, (y0 + y1) / 2], outline);
}

/** Liang-Barsky test: does the segment touch the rectangle. */
function segmentMeetsRect([ax, ay], [bx, by], { x0, y0, x1, y1 }) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edges = [
    [-dx, ax - x0],
    [dx, x1 - ax],
    [-dy, ay - y0],
    [dy, y1 - ay],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 < t1;
}

/** Even-odd point in polygon. */
function pointInPolygon([px, py], outline) {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i, i += 1) {
    const [xi, yi] = outline[i];
    const [xj, yj] = outline[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The known rows that meet a crop, as the agent sees them: outlines in crop pixels, not clipped
 * (a point may lie outside the crop). A row is listed when its outline meets the crop.
 *
 * @param {{ section: string | null, label: string | null, outline: [number, number][] }[]} knownRows
 * @param {{ x: number, y: number, width: number, height: number }} crop
 * @returns {{ section: string | null, label: string | null, outline: [number, number][] }[]}
 */
export function knownRowsForCrop(knownRows, crop) {
  const rows = [];
  for (const { section, label, outline } of knownRows) {
    if (!outlineMeets(outline, crop)) continue;
    rows.push({
      section,
      label,
      // The image is drawn at crop.scale, so its pixels are the picture's times that scale.
      outline: outline.map(([x, y]) => [
        Math.round((x - crop.x) * (crop.scale ?? 1)),
        Math.round((y - crop.y) * (crop.scale ?? 1)),
      ]),
    });
  }
  return rows;
}

/**
 * The progress of an agent run, in plain facts. The crops are the frozen ones of
 * the run; `next` is the lowest crop not answered yet, or null; `finished` is true
 * once the run is done.
 *
 * @param {{ status: string, crops: { width: number, height: number }[],
 *   crop_results: Record<string, unknown> }} run
 */
export function progressOf(run) {
  const answered = (n) => Object.hasOwn(run.crop_results, String(n));
  const crops = run.crops.map((crop, n) => ({
    n,
    width: crop.width,
    height: crop.height,
    done: answered(n),
  }));
  const pending = crops.find((crop) => !crop.done);
  return {
    crops_total: crops.length,
    crops_done: crops.filter((crop) => crop.done).length,
    next: pending ? pending.n : null,
    finished: run.status === 'done',
    crops,
  };
}
