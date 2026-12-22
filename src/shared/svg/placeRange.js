/**
 * The places a row (or one piece of a row) numbers: `{ from, to }`.
 *
 * Works on a DOM line element and on an `index()` line row. Kept in its own
 * file so that `geometry.js` and `graveLayout.js` can both use it without an
 * import cycle.
 */

/**
 * A whole number >= 1, or null. `null` and the empty string are not numbers
 * here (`Number(null)` is 0, which would look like a valid zero).
 * @param {unknown} value
 * @returns {number | null}
 */
export function wholeNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 ? number : null;
}

/** Reads one field from an element (by attribute name) or an index row (by key). */
function field(row, attribute, key) {
  if (typeof row?.getAttribute === 'function') return row.getAttribute(attribute);
  return row?.[key] ?? null;
}

/**
 * The first place a row (or piece) numbers: `data-place-from` / `placeFrom` when
 * it is a whole number >= 1, otherwise 1.
 * @param {any} row
 * @returns {number}
 */
export function placeFromOf(row) {
  return wholeNumberOrNull(field(row, 'data-place-from', 'placeFrom')) ?? 1;
}

/**
 * The place range of a row.
 *
 * - `from` is `placeFromOf(row)`.
 * - `count` is `data-grave-count` (`count`) when it is a whole number >= 1.
 *   Otherwise, when both place ends are valid and `to >= from`, it is
 *   `to - from + 1`. Otherwise there is no range.
 * - `to` is `from + count - 1`, so a count wins over a stale `data-place-to`.
 *
 * @param {any} row a line element, or a line row from `index()`
 * @returns {{ from: number, to: number } | null} null when the row has no count
 */
export function placeRange(row) {
  const from = placeFromOf(row);
  const storedCount = wholeNumberOrNull(field(row, 'data-grave-count', 'count'));
  if (storedCount !== null) return { from, to: from + storedCount - 1 };
  const storedFrom = wholeNumberOrNull(field(row, 'data-place-from', 'placeFrom'));
  const placeTo = wholeNumberOrNull(field(row, 'data-place-to', 'placeTo'));
  if (storedFrom !== null && placeTo !== null && placeTo >= storedFrom) {
    return { from, to: placeTo };
  }
  return null;
}
