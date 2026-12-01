/**
 * Number helpers shared by parse, serialize and geometry. Coordinates are
 * rounded to 2 decimals; `-0` is normalised to `0` so output is stable.
 */

const NUMBER_SOURCE = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const NUMBER_GLOBAL = new RegExp(NUMBER_SOURCE, 'g');

/**
 * @param {number} value
 * @returns {number}
 */
export function roundNumber(value) {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/**
 * @param {number} value
 * @returns {string}
 */
export function formatNumber(value) {
  return String(roundNumber(value));
}

/**
 * Rounds every number inside a text value (points, path data, a single
 * number) and keeps the separators and command letters as they are.
 * @param {string} text
 * @returns {string}
 */
export function normalizeNumbers(text) {
  return String(text).replace(NUMBER_GLOBAL, (token) => {
    const n = Number(token);
    return Number.isFinite(n) ? formatNumber(n) : token;
  });
}

/**
 * All numeric tokens in a text value, in order.
 * @param {string | null | undefined} text
 * @returns {string[]}
 */
export function numberTokens(text) {
  return (text ?? '').match(NUMBER_GLOBAL) ?? [];
}

/** Source of the number pattern, for the path tokenizer in geometry.js. */
export const NUMBER_PATTERN_SOURCE = NUMBER_SOURCE;
