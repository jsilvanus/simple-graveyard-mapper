/**
 * Deny-list rule. An entry is a grave code, or a wildcard that covers a whole
 * part of a section. The rule lives here and nowhere else.
 *
 * Entries (normalised form in brackets, the form that is stored):
 *
 * - `II.12.7.a`  only that slot                     (stored as `II.12.7.a`)
 * - `II.12.7`    the place and both of its slots    (stored as `II.12.7`)
 * - `II.12.7.*`  the same as `II.12.7`              (stored as `II.12.7`)
 * - `II.12.*`    every grave on line 12 of section II
 * - `II.*`       every grave in section II
 *
 * `*` is allowed only as the last segment, after at least the section. Matching
 * is by keys: a grave is denied when the entry is one of its keys (`denyKeysFor`).
 * `denyKeysSql` produces the same keys in SQL, so lookups stay on the unique
 * index of `denied_codes`.
 */
import { formatGraveCode, parseGraveCode } from '../../shared/svg/graveCode.js';

const SECTION = /^[A-Za-z0-9]+$/;
const POSITIVE_INT = /^[1-9]\d*$/;

/**
 * Parses a deny-list entry typed by staff.
 *
 * Errors are values, as in graveCode.js. `error` is one of the grave code
 * errors (`not_a_string`, `format`, `section`, `line`, `place`, `slot`) or
 * `wildcard` for a misplaced or unsupported `*`.
 *
 * @param {unknown} input
 * @returns {{ ok: true, value: string } | { ok: false, error: string, message: string }}
 */
export function parseDenyEntry(input) {
  if (typeof input !== 'string') {
    return { ok: false, error: 'not_a_string', message: 'grave code must be a string' };
  }
  const text = input.trim();
  if (!text.includes('*')) {
    const parsed = parseGraveCode(text);
    if (!parsed.ok) return parsed;
    return { ok: true, value: formatGraveCode(parsed.value).value };
  }
  if (!text.endsWith('.*') || text.indexOf('*') !== text.length - 1) {
    return {
      ok: false,
      error: 'wildcard',
      message: '* may only be the last segment, after the section, for example II.* or II.12.*',
    };
  }
  const parts = text.slice(0, -2).split('.');
  if (parts.length > 3) {
    return {
      ok: false,
      error: 'wildcard',
      message: 'a wildcard covers a section, a line or a place, for example II.12.7.*',
    };
  }
  const [section, line, place] = parts;
  if (!SECTION.test(section)) {
    return {
      ok: false,
      error: 'section',
      message: 'section must be a Roman numeral or a letter-digit label',
    };
  }
  if (line !== undefined && !POSITIVE_INT.test(line)) {
    return {
      ok: false,
      error: 'line',
      message: 'line must be a positive integer without leading zeros',
    };
  }
  if (place !== undefined && !POSITIVE_INT.test(place)) {
    return {
      ok: false,
      error: 'place',
      message: 'place must be a positive integer without leading zeros',
    };
  }
  // A place wildcard is the same entry as the place itself: it covers both slots.
  return { ok: true, value: parts.length === 3 ? parts.join('.') : `${parts.join('.')}.*` };
}

/**
 * Deny keys of a grave code: the code itself, the code without its slot, and
 * every wildcard over its section, line or place.
 *
 * @param {string} graveCode canonical code, with or without a slot
 * @returns {string[]}
 */
export function denyKeysFor(graveCode) {
  const parts = graveCode.split('.');
  const keys = [graveCode];
  if (parts.length === 4) keys.push(parts.slice(0, 3).join('.'));
  for (let n = Math.min(parts.length, 3); n >= 1; n -= 1) {
    keys.push(`${parts.slice(0, n).join('.')}.*`);
  }
  return keys;
}

/**
 * SQL array expression of the deny keys of a graves row. Same meaning as
 * `denyKeysFor`, computed from the stored grave_code, so the two cannot drift.
 * Use as `d.grave_code = ANY(${denyKeysSql('g')})`.
 *
 * @param {string} alias table alias (or table name) of the graves row
 * @returns {string}
 */
export function denyKeysSql(alias) {
  const parts = `(string_to_array(${alias}.grave_code, '.'))`;
  return `ARRAY[
    ${alias}.grave_code,
    array_to_string(${parts}[1:3], '.'),
    array_to_string(${parts}[1:3], '.') || '.*',
    array_to_string(${parts}[1:2], '.') || '.*',
    ${parts}[1] || '.*'
  ]::text[]`;
}

/**
 * @param {Set<string>} denied set of stored deny entries
 * @param {string} graveCode
 * @returns {boolean}
 */
export function isDenied(denied, graveCode) {
  return denyKeysFor(graveCode).some((key) => denied.has(key));
}

/**
 * Whether a stored or typed entry covers a grave code.
 *
 * @param {string} entry
 * @param {string} graveCode
 * @returns {boolean}
 */
export function entryCovers(entry, graveCode) {
  const parsed = parseDenyEntry(entry);
  return parsed.ok && denyKeysFor(graveCode).includes(parsed.value);
}
