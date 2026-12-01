/**
 * Hauta-Prime adapter: CSV export of the grave register. Parsing and
 * normalisation are in src/shared/import/hauta-prime.js so the admin
 * pre-filter uses the same rules.
 */
import { z } from 'zod';
import {
  defaultConfig,
  isRemoved,
  normaliseCells,
  readRows,
} from '../../../shared/import/hauta-prime.js';

export const name = 'hauta-prime';

/** Accepts a regular expression that has at least two capture groups (base and slot letter). */
function hasSlotGroups(pattern) {
  try {
    return new RegExp(`${pattern}|`).exec('').length - 1 >= 2;
  } catch {
    return false;
  }
}

const column = z.number().int().min(1).max(50);
const optionalColumn = column.nullable();

/** Validates the config stored per graveyard (edited by admins). */
export const configSchema = z
  .object({
    columns: z
      .object({
        name: column,
        grave_code: column,
        legacy_grave: optionalColumn,
        removal: optionalColumn,
        birth_date: optionalColumn,
        death_date: optionalColumn,
      })
      .strict(),
    slot: z
      .object({
        pattern: z
          .string()
          .min(1)
          .max(200)
          .refine(hasSlotGroups, 'must be a regular expression with at least two groups'),
        map: z.record(
          z.string().regex(/^[A-Za-z]$/, 'keys must be single letters'),
          z.enum(['a', 'b'], { message: 'must be a or b' }),
        ),
      })
      .strict(),
    hasHeader: z.boolean(),
  })
  .strict();

/** @returns {import('../../../shared/import/hauta-prime.js').HautaPrimeConfig} */
export function defaults() {
  return defaultConfig();
}

/**
 * @param {Buffer} buffer
 * @param {import('../../../shared/import/hauta-prime.js').HautaPrimeConfig} config
 * @returns {{ rowNumber: number, cells: string[] }[]} raw rows (header excluded)
 */
export function parse(buffer, config) {
  return readRows(buffer.toString('utf8'), config).rows;
}

/**
 * @param {{ cells: string[] }} rawRow
 * @param {import('../../../shared/import/hauta-prime.js').HautaPrimeConfig} config
 */
export function isRemovedRow(rawRow, config) {
  return isRemoved(rawRow.cells, config);
}

/**
 * @param {{ cells: string[] }} rawRow
 * @param {import('../../../shared/import/hauta-prime.js').HautaPrimeConfig} config
 */
export function normalise(rawRow, config) {
  return normaliseCells(rawRow.cells, config);
}

export default {
  name,
  defaults,
  configSchema,
  parse,
  isRemovedRow,
  normalise,
};
