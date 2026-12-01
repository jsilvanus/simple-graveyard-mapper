/**
 * Pure classification of parsed source rows for a dry run. The database state
 * (denied codes, existing graves, the published index) is passed in, so every
 * outcome can be unit tested without a database.
 *
 * Outcomes, in the order they are checked:
 *   removed_server  the row has a legacy-grave or removal value (never stored)
 *   invalid         the row does not normalise; reported, never corrected
 *   denied          the code is on the deny list
 *   duplicate       the same code and name occurred earlier in the file
 *   existing        additive: the code and name exist; replacing: the grave is
 *                   hidden (hidden graves survive a replacing import)
 *   to_insert       the row will be inserted
 */
import { isDenied } from '../graves/denied.js';

export const OUTCOMES = Object.freeze(['to_insert', 'existing', 'denied', 'duplicate', 'invalid']);

/** @param {string} code @param {string} name */
export const graveKey = (code, name) => `${code}\u0000${name}`;
/** @param {string} section @param {number} line */
export const lineKey = (section, line) => `${section}\u0001${line}`;

/**
 * @typedef {{ grave_code: string, name: string, status: 'active' | 'hidden', section: string, line: number }} ExistingGrave
 */

/**
 * @param {{
 *   rawRows: { rowNumber: number, cells: string[] }[],
 *   adapter: {
 *     isRemovedRow: (raw: any, config: any) => boolean,
 *     normalise: (raw: any, config: any) => any,
 *   },
 *   config: unknown,
 *   type: 'additive' | 'replacing',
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
    to_insert: 0,
    to_replace: 0,
    line_not_on_map: 0,
  };
  const existing = new Map(graves.map((grave) => [graveKey(grave.grave_code, grave.name), grave]));
  const seen = new Set();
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
    if (hit && (type === 'additive' || hit.status === 'hidden')) {
      counts.existing += 1;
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

  const lines = [...fileLines.values()];
  if (type === 'replacing') {
    const replaceKeys = new Set(lines.map(([section, line]) => lineKey(section, line)));
    counts.to_replace = graves.filter(
      (grave) => grave.status === 'active' && replaceKeys.has(lineKey(grave.section, grave.line)),
    ).length;
  }
  return { counts, rows, lines: type === 'replacing' ? lines : [] };
}
