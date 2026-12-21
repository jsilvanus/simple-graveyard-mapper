/**
 * Pure logic for the "advanced" row mode. One grave row (same section and
 * line) can be drawn as several polygon pieces. Each piece carries its own
 * place range (`data-place-from`, `data-place-to`) and its grave count
 * (`data-grave-count`, equal to the range length in advanced mode).
 *
 * Errors are returned as translation keys so the panel can show them in the
 * user's language.
 */

import { walkElements } from '../../../shared/svg/xml.js';

export const ROW_MODE_KEY = 'sigma-row-mode';
export const ROW_MODES = ['simple', 'advanced'];
export const DEFAULT_ROW_MODE = 'simple';

/** @param {unknown} value @returns {'simple' | 'advanced'} */
export function normalizeRowMode(value) {
  return ROW_MODES.includes(/** @type {string} */ (value))
    ? /** @type {'simple' | 'advanced'} */ (value)
    : DEFAULT_ROW_MODE;
}

/** The browser's localStorage, or null when it is missing or blocked. */
export function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {{ getItem: (key: string) => string | null } | null} [storage]
 * @returns {'simple' | 'advanced'}
 */
export function readRowMode(storage = browserStorage()) {
  try {
    return normalizeRowMode(storage?.getItem(ROW_MODE_KEY) ?? null);
  } catch {
    return DEFAULT_ROW_MODE;
  }
}

/**
 * @param {{ setItem: (key: string, value: string) => void } | null} storage
 * @param {unknown} mode
 */
export function writeRowMode(storage, mode) {
  try {
    storage?.setItem(ROW_MODE_KEY, normalizeRowMode(mode));
  } catch {
    // Storage is blocked or full: the mode simply does not persist.
  }
}

/**
 * Parses a whole number of at least 1. Returns null for anything else.
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseWholeNumber(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/**
 * Range from a first place and a grave count. The last place is
 * `from + count - 1`.
 * @param {unknown} from
 * @param {unknown} count
 * @returns {{ from: number, to: number, count: number } | { error: string }}
 */
export function rangeFromCount(from, count) {
  const f = parseWholeNumber(from);
  const c = parseWholeNumber(count);
  if (f === null || c === null) return { error: 'rowPieceErrorInteger' };
  return { from: f, to: f + c - 1, count: c };
}

/**
 * Range from a first place and a last place. The count is `end - from + 1`.
 * @param {unknown} from
 * @param {unknown} end
 * @returns {{ from: number, to: number, count: number } | { error: string }}
 */
export function rangeFromEnd(from, end) {
  const f = parseWholeNumber(from);
  const e = parseWholeNumber(end);
  if (f === null || e === null) return { error: 'rowPieceErrorInteger' };
  if (e < f) return { error: 'rowPieceErrorOrder' };
  return { from: f, to: e, count: e - f + 1 };
}

/**
 * @typedef {{ id: string | null, from: number | null, to: number | null, count: number | null }} RowPiece
 */

/** @param {RowPiece} piece */
export function hasRange(piece) {
  return piece.from != null && piece.to != null;
}

/**
 * Two inclusive place ranges overlap when neither ends before the other starts.
 * @param {{ from: number, to: number }} a
 * @param {{ from: number, to: number }} b
 */
export function rangesOverlap(a, b) {
  return a.from <= b.to && b.from <= a.to;
}

/**
 * The first other piece whose range overlaps `range`, or null. The piece with
 * `ownId` is skipped, and pieces without a range never overlap.
 * @param {RowPiece[]} pieces
 * @param {string | null} ownId
 * @param {{ from: number, to: number }} range
 * @returns {RowPiece | null}
 */
export function findRangeOverlap(pieces, ownId, range) {
  return (
    pieces.find((piece) => piece.id !== ownId && hasRange(piece) && rangesOverlap(piece, range)) ??
    null
  );
}

/**
 * Pieces in place order: by first place (pieces without a range last), then by id.
 * Returns a new array.
 * @param {RowPiece[]} pieces
 * @returns {RowPiece[]}
 */
export function sortPieces(pieces) {
  return [...pieces].sort((a, b) => {
    const fa = a.from ?? Number.POSITIVE_INFINITY;
    const fb = b.from ?? Number.POSITIVE_INFINITY;
    if (fa !== fb) return fa - fb;
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });
}

/**
 * Every line polygon (`data-kind` line or row) with the given section and line
 * number, read from the document.
 * @param {any} doc
 * @param {string} section
 * @param {string | number} line
 * @returns {RowPiece[]}
 */
export function collectRowPieces(doc, section, line) {
  const root = doc?.documentElement;
  if (!root) return [];
  const pieces = [];
  for (const node of walkElements(root)) {
    const kind = node.getAttribute('data-kind');
    if (kind !== 'line' && kind !== 'row') continue;
    if (node.getAttribute('data-section') !== section) continue;
    if (node.getAttribute('data-line') !== String(line)) continue;
    pieces.push({
      id: node.getAttribute('id'),
      from: parseWholeNumber(node.getAttribute('data-place-from')),
      to: parseWholeNumber(node.getAttribute('data-place-to')),
      count: parseWholeNumber(node.getAttribute('data-grave-count')),
    });
  }
  return pieces;
}

/**
 * Attribute changes that store a resolved range on a piece.
 * @param {{ from: number, to: number, count: number }} range
 * @returns {Record<string, string>}
 */
export function rangeAttributes(range) {
  return {
    'data-place-from': String(range.from),
    'data-place-to': String(range.to),
    'data-grave-count': String(range.count),
  };
}
