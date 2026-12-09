/**
 * Pure CSV/TSV reading and writing for imports. No Node built-ins, so the
 * admin pre-filter runs the same code in the browser.
 *
 * - delimiter `\t`, `;` or `,`, detected from the first line (outside quotes)
 * - a leading UTF-8 byte order mark is ignored
 * - quoted fields, with `""` as an escaped quote; quoted newlines are kept
 * - blank lines are skipped by default, or kept when `keepEmptyRows` is true
 */

/**
 * @param {string} text
 * @param {{ keepEmptyRows?: boolean }} [options]
 * @returns {{ delimiter: '\t' | ';' | ',', rows: string[][] }}
 */
export function parseCsv(text, { keepEmptyRows = false } = {}) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delimiter = detectDelimiter(source);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;

  const endRow = () => {
    row.push(cell);
    cell = '';
    if (keepEmptyRows || row.some((value) => value.length > 0)) rows.push(row);
    row = [];
  };

  while (i < source.length) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      endRow();
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
    } else {
      cell += ch;
    }
    i += 1;
  }
  if (cell.length > 0 || row.length > 0) endRow();
  return { delimiter, rows };
}

/**
 * Writes rows as CSV with `;` as the delimiter. Cells that contain the
 * delimiter, a quote or a line break are quoted.
 *
 * @param {string[][]} rows
 * @returns {string} CRLF-terminated lines
 */
export function writeCsv(rows) {
  return rows
    .map((row) => row.map(quoteCell).join(';'))
    .map((line) => `${line}\r\n`)
    .join('');
}

/** @param {string} value */
function quoteCell(value) {
  if (/[";\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

/**
 * The first line decides: the delimiter that occurs more often outside quotes.
 * A tie (or no delimiter at all) prefers `\t`, then `;`, then `,`.
 *
 * @param {string} text
 * @returns {'\t' | ';' | ','}
 */
export function detectDelimiter(text) {
  let tabs = 0;
  let semicolons = 0;
  let commas = 0;
  let quoted = false;
  for (const ch of text) {
    if (ch === '\n' || ch === '\r') break;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '\t') tabs += 1;
    else if (!quoted && ch === ';') semicolons += 1;
    else if (!quoted && ch === ',') commas += 1;
  }
  if (tabs > 0 && tabs >= semicolons && tabs >= commas) return '\t';
  return commas > semicolons ? ',' : ';';
}
