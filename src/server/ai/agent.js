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

const coord = z.number().int().min(0).max(COORD_MAX);
/** One known row of the map, in background pixels. Nothing else is accepted: no names. */
export const knownRowSchema = z
  .object({
    section: z.string().max(20).nullable(),
    label: z.string().max(20).nullable(),
    box: z
      .tuple([coord, coord, coord, coord])
      .refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, 'must have x1 > x0 and y1 > y0'),
  })
  .strict();
export const knownRowsSchema = z.array(knownRowSchema).max(MAX_KNOWN_ROWS);

/**
 * The known rows that meet a crop, as the agent sees them: boxes in crop pixels,
 * clipped to the crop. A row that touches the crop only along an edge is left out.
 *
 * @param {{ section: string | null, label: string | null, box: number[] }[]} knownRows
 * @param {{ x: number, y: number, width: number, height: number }} crop
 * @returns {{ section: string | null, label: string | null, box: number[] }[]}
 */
export function knownRowsForCrop(knownRows, crop) {
  const rows = [];
  for (const { section, label, box } of knownRows) {
    const x0 = Math.max(box[0], crop.x);
    const y0 = Math.max(box[1], crop.y);
    const x1 = Math.min(box[2], crop.x + crop.width);
    const y1 = Math.min(box[3], crop.y + crop.height);
    if (x1 <= x0 || y1 <= y0) continue;
    rows.push({
      section,
      label,
      box: [x0 - crop.x, y0 - crop.y, x1 - crop.x, y1 - crop.y],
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
