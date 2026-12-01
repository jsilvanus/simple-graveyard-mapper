/**
 * Hauta-Prime CSV layout: pure functions shared by the server adapter and the
 * admin pre-filter. Columns are 1-based. Nothing here corrects a value: a code
 * that does not parse after slot mapping is reported as invalid.
 */
import { formatGraveCode, parseGraveCode } from '../svg/graveCode.js';
import { parseCsv } from './csv.js';
import { parseDateCell } from './dates.js';

/** Longest grave code accepted from a source file. */
export const MAX_CODE_LENGTH = 60;
/** Longest name accepted from a source file. */
export const MAX_NAME_LENGTH = 200;

/** @returns {HautaPrimeConfig} a fresh copy of the default configuration */
export function defaultConfig() {
  return {
    columns: {
      name: 1,
      grave_code: 2,
      legacy_grave: 3,
      removal: 4,
      birth_date: null,
      death_date: null,
    },
    slot: {
      pattern: '^(.*?)[.]?([abAB])$',
      map: { a: 'a', b: 'b', A: 'a', B: 'b' },
    },
    hasHeader: true,
  };
}

/**
 * @typedef {{
 *   columns: {
 *     name: number,
 *     grave_code: number,
 *     legacy_grave: number | null,
 *     removal: number | null,
 *     birth_date: number | null,
 *     death_date: number | null,
 *   },
 *   slot: { pattern: string, map: Record<string, 'a' | 'b'> },
 *   hasHeader: boolean,
 * }} HautaPrimeConfig
 */

/**
 * Splits a file into data rows. The header row, when configured, is returned
 * apart. Row numbers count every non-blank line of the file from 1.
 *
 * @param {string} text
 * @param {HautaPrimeConfig} config
 * @returns {{ header: string[] | null, rows: { rowNumber: number, cells: string[] }[] }}
 */
export function readRows(text, config) {
  const { rows } = parseCsv(text);
  let header = null;
  let start = 0;
  if (config.hasHeader && rows.length > 0) {
    header = rows[0];
    start = 1;
  }
  return {
    header,
    rows: rows.slice(start).map((cells, index) => ({
      rowNumber: index + start + 1,
      cells,
    })),
  };
}

/**
 * @param {string[]} cells
 * @param {number | null} column 1-based, or null for an unused column
 * @returns {string}
 */
export function cellAt(cells, column) {
  if (column === null) return '';
  return cells[column - 1] ?? '';
}

/**
 * True when the row must not be imported: the legacy-grave column or the
 * removal column has any value. Used by the admin pre-filter and again on the
 * server, so a removed row never reaches the database.
 *
 * @param {string[]} cells
 * @param {HautaPrimeConfig} config
 */
export function isRemoved(cells, config) {
  const legacy = cellAt(cells, config.columns.legacy_grave).trim();
  const removal = cellAt(cells, config.columns.removal).trim();
  return legacy !== '' || removal !== '';
}

/**
 * Maps the source slot notation to `a` or `b` in the code. When the raw code
 * has a slot suffix matching the configured pattern and the part before it is
 * a valid `section.line.place`, the mapped letter is appended. Otherwise the
 * code is returned as given.
 *
 * @param {string} raw
 * @param {HautaPrimeConfig} config
 * @returns {{ ok: true, code: string } | { ok: false, error: 'slot' }}
 */
export function mapSlot(raw, config) {
  const match = new RegExp(config.slot.pattern).exec(raw);
  if (!match) return { ok: true, code: raw };
  const base = match[1];
  const letter = match[match.length - 1];
  const parsedBase = parseGraveCode(base);
  if (!parsedBase.ok || parsedBase.value.slot !== null) return { ok: true, code: raw };
  const mapped = Object.hasOwn(config.slot.map, letter) ? config.slot.map[letter] : undefined;
  if (mapped === undefined) return { ok: false, error: 'slot' };
  return { ok: true, code: `${base}.${mapped}` };
}

/**
 * @typedef {{
 *   name: string,
 *   grave_code: string,
 *   section: string,
 *   line: number,
 *   place: number,
 *   slot: 'a' | 'b' | null,
 *   birth_date: string | null,
 *   death_date: string | null,
 *   birth_year: number | null,
 *   death_year: number | null,
 * }} NormalisedRow
 */

/**
 * Turns one source row into a grave row, or an error code. The error codes
 * are stable identifiers; the UI maps them to Finnish text.
 *
 * @param {string[]} cells
 * @param {HautaPrimeConfig} config
 * @returns {{ ok: true, row: NormalisedRow } | { ok: false, error: string, grave_code_raw: string }}
 */
export function normaliseCells(cells, config) {
  const rawCode = cellAt(cells, config.columns.grave_code);
  // The raw code (trimmed to the limit) travels with every failure, so staff
  // can find the source row. It is never corrected.
  const fail = (error) => ({ ok: false, error, grave_code_raw: rawCode.slice(0, MAX_CODE_LENGTH) });

  const name = cellAt(cells, config.columns.name).trim();
  if (name === '') return fail('name_missing');
  if (name.length > MAX_NAME_LENGTH) return fail('name_length');

  if (rawCode === '') return fail('code_missing');
  if (rawCode.length > MAX_CODE_LENGTH) return fail('format');

  const slotted = mapSlot(rawCode, config);
  if (!slotted.ok) return fail(slotted.error);
  const parsed = parseGraveCode(slotted.code);
  if (!parsed.ok) return fail(parsed.error);

  const birth = dateColumn(cells, config.columns.birth_date);
  if (!birth.ok) return fail('birth_date');
  const death = dateColumn(cells, config.columns.death_date);
  if (!death.ok) return fail('death_date');

  const { section, line, place, slot } = parsed.value;
  return {
    ok: true,
    row: {
      name,
      grave_code: formatGraveCode(parsed.value).value,
      section,
      line,
      place,
      slot,
      birth_date: birth.date,
      death_date: death.date,
      birth_year: birth.year,
      death_year: death.year,
    },
  };
}

/**
 * @param {string[]} cells
 * @param {number | null} column
 * @returns {{ ok: true, date: string | null, year: number | null } | { ok: false }}
 */
function dateColumn(cells, column) {
  if (column === null) return { ok: true, date: null, year: null };
  const parsed = parseDateCell(cellAt(cells, column));
  if (!parsed.ok) return { ok: false };
  if (parsed.kind === 'date') return { ok: true, date: parsed.value, year: null };
  if (parsed.kind === 'year') return { ok: true, date: null, year: parsed.value };
  return { ok: true, date: null, year: null };
}

/**
 * Width of the layout: the highest configured column.
 *
 * @param {HautaPrimeConfig} config
 */
export function layoutWidth(config) {
  return Math.max(...Object.values(config.columns).filter((value) => value !== null));
}
