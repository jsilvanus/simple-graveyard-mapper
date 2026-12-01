/**
 * Pure classification of parsed source rows for a dry run. The database state
 * (denied codes, existing graves, the published index) is passed in, so every
 * outcome can be unit tested without a database.
 *
 * Row outcomes, in the order they are checked:
 *   removed_server  the row has a legacy-grave or removal value (never stored)
 *   invalid         the row does not normalise; reported, never corrected
 *   denied          the code is on the deny list
 *   duplicate       the same code and name occurred earlier in the file
 *   existing        the code and name already exist (matched; never inserted)
 *   to_insert       the row will be inserted
 *
 * Missing graves (P12d): for `replacing` the scope is the (section, line)
 * pairs present in the file, for `full` the whole graveyard. Every grave in
 * scope, active or hidden, that has no valid row in the file is missing. The
 * importer never changes a missing grave on its own; staff decide.
 */
import { isDenied } from '../graves/denied.js';

export const OUTCOMES = Object.freeze(['to_insert', 'existing', 'denied', 'duplicate', 'invalid']);

/** @param {string} code @param {string} name */
export const graveKey = (code, name) => `${code}\u0000${name}`;
/** @param {string} section @param {number} line */
export const lineKey = (section, line) => `${section}\u0001${line}`;

const DATE_FIELDS = ['birth_date', 'death_date', 'birth_year', 'death_year'];

/**
 * @typedef {{
 *   id?: string, grave_code: string, name: string, status: 'active' | 'hidden',
 *   section: string, line: number,
 *   birth_date?: string | null, death_date?: string | null,
 *   birth_year?: number | null, death_year?: number | null,
 * }} ExistingGrave
 */

/**
 * @param {{
 *   rawRows: { rowNumber: number, cells: string[] }[],
 *   adapter: {
 *     isRemovedRow: (raw: any, config: any) => boolean,
 *     normalise: (raw: any, config: any) => any,
 *   },
 *   config: unknown,
 *   type: 'additive' | 'replacing' | 'full',
 *   denied: Set<string>,
 *   graves: ExistingGrave[],
 *   mappedLines: Set<string> | null,
 * }} input `mappedLines` is null when no map has been published
 */
export function classify({ rawRows, adapter, config, type, denied, graves, mappedLines }) {
  const counts = {
    received: 0,
    removed_server: 0,
    invalid: 0,
    denied: 0,
    duplicates: 0,
    existing: 0,
    to_update: 0,
    to_insert: 0,
    missing: 0,
    possible_change: 0,
    not_in_file: 0,
    line_not_on_map: 0,
  };
  const existing = new Map(graves.map((grave) => [graveKey(grave.grave_code, grave.name), grave]));
  const seen = new Set();
  /** @type {Set<string>} every valid row's key, denied and duplicate rows included */
  const fileKeys = new Set();
  /** @type {Map<string, string>} grave code to the first name the file gives it */
  const fileNameByCode = new Map();
  /** @type {Map<string, [string, number]>} lines present in the file (valid rows only) */
  const fileLines = new Map();
  /** @type {{ rowNumber: number, outcome: string, row: object }[]} */
  const rows = [];

  for (const raw of rawRows) {
    counts.received += 1;
    if (adapter.isRemovedRow(raw, config)) {
      counts.removed_server += 1;
      continue;
    }
    const normalised = adapter.normalise(raw, config);
    if (!normalised.ok) {
      counts.invalid += 1;
      rows.push({
        rowNumber: raw.rowNumber,
        outcome: 'invalid',
        row: {
          rowNumber: raw.rowNumber,
          error: normalised.error,
          grave_code_raw: normalised.grave_code_raw ?? '',
        },
      });
      continue;
    }
    const data = normalised.row;
    fileLines.set(lineKey(data.section, data.line), [data.section, data.line]);
    fileKeys.add(graveKey(data.grave_code, data.name));
    if (!fileNameByCode.has(data.grave_code)) fileNameByCode.set(data.grave_code, data.name);

    const base = { rowNumber: raw.rowNumber, ...data };
    if (isDenied(denied, data.grave_code)) {
      counts.denied += 1;
      rows.push({ rowNumber: raw.rowNumber, outcome: 'denied', row: base });
      continue;
    }
    const key = graveKey(data.grave_code, data.name);
    if (seen.has(key)) {
      counts.duplicates += 1;
      rows.push({ rowNumber: raw.rowNumber, outcome: 'duplicate', row: base });
      continue;
    }
    seen.add(key);

    const hit = existing.get(key);
    if (hit) {
      counts.existing += 1;
      if (type !== 'additive' && datesDiffer(hit, data)) {
        counts.to_update += 1;
        base.dates_changed = true;
      }
      rows.push({ rowNumber: raw.rowNumber, outcome: 'existing', row: base });
      continue;
    }

    if (mappedLines && !mappedLines.has(lineKey(data.section, data.line))) {
      counts.line_not_on_map += 1;
      base.line_not_on_map = true;
    }
    counts.to_insert += 1;
    rows.push({ rowNumber: raw.rowNumber, outcome: 'to_insert', row: base });
  }

  /** @type {object[]} */
  const missing = [];
  if (type === 'additive') {
    counts.not_in_file = graves.filter(
      (grave) => !fileKeys.has(graveKey(grave.grave_code, grave.name)),
    ).length;
  } else {
    const replaceKeys = new Set([...fileLines.keys()]);
    const scope = (grave) => type === 'full' || replaceKeys.has(lineKey(grave.section, grave.line));
    // Scope size is stored with the run so a commit can detect changes.
    const scoped = graves.filter(scope);
    for (const grave of scoped) {
      if (fileKeys.has(graveKey(grave.grave_code, grave.name))) continue;
      const possible = fileNameByCode.get(grave.grave_code);
      missing.push({
        grave_id: grave.id,
        grave_code: grave.grave_code,
        name: grave.name,
        status: grave.status,
        birth: grave.birth_date ?? grave.birth_year ?? null,
        death: grave.death_date ?? grave.death_year ?? null,
        possible_change_name: possible ?? null,
      });
      if (possible) counts.possible_change += 1;
    }
    counts.missing = missing.length;
    counts.scope_count = scoped.length;
  }
  const lines = [...fileLines.values()];
  return { counts, rows, lines: type === 'replacing' ? lines : [], missing };
}

/**
 * True when the file gives a date value that differs from the stored one. A
 * file without any date for the grave never changes stored dates.
 *
 * @param {ExistingGrave} stored
 * @param {Record<string, unknown>} data
 */
export function datesDiffer(stored, data) {
  const given = DATE_FIELDS.filter((field) => data[field] !== undefined && data[field] !== null);
  if (given.length === 0) return false;
  return given.some((field) => String(data[field]) !== String(stored[field] ?? ''));
}
