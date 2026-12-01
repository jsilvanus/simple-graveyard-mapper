import { createHash } from 'node:crypto';
import { LAYER_KINDS } from '../../shared/svg/index.js';
import { HttpError } from '../middleware/errors.js';

/**
 * Pure helpers for the public map API. Kept free of HTTP and database code so
 * they can be unit tested directly.
 */

/**
 * `layers=a,b` → ['a', 'b']. Absent → undefined (every visible layer). Empty → [].
 * Unknown layer names are a 400, so a typo is visible to the caller.
 *
 * @param {unknown} raw
 * @returns {string[] | undefined}
 */
export function parseLayersParam(raw) {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new HttpError(400, 'layers must be a comma-separated list');
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  for (const name of names) {
    if (!LAYER_KINDS.includes(name)) {
      throw new HttpError(400, `Unknown layer: ${name}`, { details: { layer: name } });
    }
  }
  return [...new Set(names)];
}

/**
 * `background=1` includes the background layer; absent or `0` excludes it.
 *
 * @param {unknown} raw
 * @returns {boolean}
 */
export function parseBackgroundParam(raw) {
  if (raw === undefined || raw === '0') return false;
  if (raw === '1') return true;
  throw new HttpError(400, 'background must be 0 or 1');
}

/**
 * Strong-enough ETag for one published version and one query shape. The
 * version number changes on every publish, so the hash only has to tell the
 * query variants apart.
 *
 * @param {number} versionNo
 * @param {{ layers?: string, background: boolean }} query the raw layers text and the flag
 * @returns {string} a quoted ETag value
 */
export function mapEtag(versionNo, { layers = '', background }) {
  const digest = createHash('sha256')
    .update(`layers=${layers}\nbackground=${background ? 1 : 0}`)
    .digest('hex')
    .slice(0, 16);
  return `"${versionNo}-${digest}"`;
}

/**
 * Whether an If-None-Match header matches an ETag.
 * @param {string | undefined} header
 * @param {string} etag
 */
export function etagMatches(header, etag) {
  if (typeof header !== 'string') return false;
  return header
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === etag || value === `W/${etag}` || value === '*');
}
