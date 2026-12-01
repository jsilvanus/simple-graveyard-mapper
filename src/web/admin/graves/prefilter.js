/**
 * Client-side pre-filter for Hauta-Prime files, run before upload. Drops every
 * row whose legacy-grave or removal column has a value. Only kept rows are
 * serialised: the removal column's value is blanked, never sent, and removed
 * rows never leave the browser. Column positions stay as configured, so the
 * server reads the upload with the same configuration.
 */
import { writeCsv } from '../../../shared/import/csv.js';
import { cellAt, isRemoved, layoutWidth, readRows } from '../../../shared/import/hauta-prime.js';

/** Columns whose values are sent. Every other column is blank in the upload. */
function sentColumns(config) {
  return new Set(
    [
      config.columns.name,
      config.columns.grave_code,
      config.columns.birth_date,
      config.columns.death_date,
    ].filter((column) => column !== null),
  );
}

/**
 * @param {string} text the file's text content
 * @param {import('../../../shared/import/hauta-prime.js').HautaPrimeConfig} config
 * @returns {{ keptCount: number, removedCount: number, csv: string }}
 */
export function prefilter(text, config) {
  const { header, rows } = readRows(text, config);
  const width = layoutWidth(config);
  const sent = sentColumns(config);
  const blankRow = () => Array.from({ length: width }, () => '');
  const project = (cells) => {
    const out = blankRow();
    for (const column of sent) out[column - 1] = cellAt(cells, column);
    return out;
  };

  const kept = rows.filter((row) => !isRemoved(row.cells, config));
  const removedCount = rows.length - kept.length;
  const lines = [];
  if (header) lines.push(project(header));
  for (const row of kept) lines.push(project(row.cells));
  return { keptCount: kept.length, removedCount, csv: writeCsv(lines) };
}
