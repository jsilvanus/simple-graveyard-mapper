/**
 * The printed label of a grave row, as the agent and the API may report it and the editor reads it
 * from a row. One definition for the server and the browser, so the two cannot drift.
 *
 * Accepted: up to two letters, a number of up to four digits and an optional letter (13, 14A, II 12),
 * or a Roman numeral from I to XXXIX with an optional letter (XII, XIIa). Anything else, a name
 * included, is not a label.
 */

const NUMBERED = String.raw`[\p{L}]{0,2}\s?\d{1,4}\s?[\p{L}]?`;

/** @param {number} n a whole number from 1 to 3999 */
function toRoman(n) {
  let rest = n;
  let out = '';
  for (const [value, digits] of [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ]) {
    while (rest >= value) {
      out += digits;
      rest -= value;
    }
  }
  return out;
}

// Roman numerals I to XXXIX, spelled out so that XL (40) and other values are not matched. The
// optional letter after a numeral may not be a Roman digit letter, so XL is not read as X and L.
const ROMAN_NUMERALS = Array.from({ length: 39 }, (_, i) => toRoman(i + 1)).join('|');
const ROMAN = String.raw`(?:${ROMAN_NUMERALS})\s?(?:[\p{L}--[IVXLCDM]])?`;

/** Labels: 13, 14A, II 12 (numbered), or I to XXXIX with an optional letter (XII, XIIa). */
export const ROW_LABEL_PATTERN = new RegExp(String.raw`^(?:${NUMBERED}|${ROMAN})$`, 'v');

/**
 * @param {string | null | undefined} value
 * @returns {string | null} the trimmed label when it is a row label, otherwise null
 */
export function rowLabelOrNull(value) {
  const text = String(value ?? '').trim();
  return text && ROW_LABEL_PATTERN.test(text) ? text : null;
}
