import { HttpError } from '../middleware/errors.js';

/**
 * Parsing for public grave search: the query string, the optional birth and
 * death filters and the opaque cursor. Pure functions, no database or HTTP.
 */

/** Results per page. */
export const SEARCH_PAGE_SIZE = 20;
/** Shortest and longest accepted name query, in characters after trimming. */
export const NAME_MIN = 3;
export const NAME_MAX = 100;

const YEAR = /^[1-9]\d{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A birth or death filter: a year (`1931`) or a full date (`1931-04-12`).
 * Empty or absent means no filter.
 *
 * @param {unknown} raw
 * @param {string} label used in the error message
 * @returns {{ kind: 'year', year: number } | { kind: 'date', date: string } | null}
 */
export function parseDateFilter(raw, label) {
  if (raw === undefined || raw === '') return null;
  const fail = () => new HttpError(400, `${label} must be a year (1931) or a date (1931-04-12)`);
  if (typeof raw !== 'string') throw fail();
  if (YEAR.test(raw)) return { kind: 'year', year: Number(raw) };
  if (DATE.test(raw)) {
    const parsed = new Date(`${raw}T00:00:00Z`);
    if (!Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === raw) {
      return { kind: 'date', date: raw };
    }
  }
  throw fail();
}

/**
 * The name split into lowercase words. A word is a run of letters or digits,
 * so `Matti-Antero` gives two words. The database uses the same split.
 *
 * @param {string} name
 * @returns {string[]}
 */
export function queryWords(name) {
  return name
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

/**
 * Validates the search query string.
 *
 * @param {Record<string, unknown>} params the parsed query string
 * @returns {{ name: string, words: string[], birth: ReturnType<typeof parseDateFilter>,
 *   death: ReturnType<typeof parseDateFilter>, cursor: SearchCursor | null }}
 */
export function parseSearchQuery(params) {
  const name = typeof params.name === 'string' ? params.name.trim() : '';
  const length = [...name].length;
  if (length < NAME_MIN) {
    throw new HttpError(400, `name must be at least ${NAME_MIN} characters`);
  }
  if (length > NAME_MAX) {
    throw new HttpError(400, `name must be at most ${NAME_MAX} characters`);
  }
  const words = queryWords(name);
  if (words.length === 0) {
    throw new HttpError(400, 'name must contain letters or digits');
  }
  return {
    name,
    words,
    birth: parseDateFilter(params.birth, 'birth'),
    death: parseDateFilter(params.death, 'death'),
    cursor: decodeSearchCursor(params.cursor),
  };
}

/**
 * @typedef {{ n: string, c: string, i: string }} SearchCursor
 *   n: lower(name), c: grave_code, i: grave id of the last row of the page
 */

/**
 * @param {SearchCursor} last
 * @returns {string} an opaque, URL-safe cursor
 */
export function encodeSearchCursor(last) {
  return Buffer.from(JSON.stringify({ n: last.n, c: last.c, i: last.i })).toString('base64url');
}

/**
 * @param {unknown} value
 * @returns {SearchCursor | null}
 */
export function decodeSearchCursor(value) {
  if (value === undefined || value === '') return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (
      typeof parsed?.n === 'string' &&
      parsed.n.length <= NAME_MAX * 4 &&
      typeof parsed.c === 'string' &&
      parsed.c.length <= 60 &&
      typeof parsed.i === 'string' &&
      UUID.test(parsed.i)
    ) {
      return { n: parsed.n, c: parsed.c, i: parsed.i };
    }
  } catch {
    // fall through to the error below
  }
  throw new HttpError(400, 'cursor is not valid');
}
