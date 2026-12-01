import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCsv } from '../../../src/shared/import/csv.js';
import { defaultConfig } from '../../../src/shared/import/hauta-prime.js';
import { prefilter } from '../../../src/web/admin/graves/prefilter.js';

const config = defaultConfig();
const SAMPLE = [
  'Nimi;Hauta;Vanha hauta;Poisto',
  'Kuusisto Liisa;II.12.7a;;',
  'Lahtinen Pekka;II.12.8;VANHA-1;',
  'Mäkinen Eero;III.3.1;;x',
  'Laine Olli;II.14.9;;',
].join('\n');

describe('admin pre-filter', () => {
  it('removes rows with a value in the legacy or removal column', () => {
    const result = prefilter(SAMPLE, config);
    assert.equal(result.keptCount, 2);
    assert.equal(result.removedCount, 2);
  });

  it('never sends the removal or legacy column values', () => {
    const { csv } = prefilter(SAMPLE, config);
    assert.doesNotMatch(csv, /VANHA|;x/);
    const rows = parseCsv(csv).rows;
    assert.deepEqual(rows[0], ['Nimi', 'Hauta', '', '']);
    assert.deepEqual(rows[1], ['Kuusisto Liisa', 'II.12.7a', '', '']);
    assert.equal(rows.length, 3);
  });

  it('keeps the configured date columns and drops the rest', () => {
    const dated = {
      ...defaultConfig(),
      columns: { ...defaultConfig().columns, birth_date: 5, death_date: 6 },
    };
    const text = ['Nimi;Hauta;Vanha;Poisto;Syntymä;Kuolema', 'A;I.1.1;;;1.2.1900;1950'].join('\n');
    const { csv, keptCount } = prefilter(text, dated);
    assert.equal(keptCount, 1);
    assert.deepEqual(parseCsv(csv).rows[1], ['A', 'I.1.1', '', '', '1.2.1900', '1950']);
  });

  it('keeps every row when nothing is removed', () => {
    const { removedCount, keptCount } = prefilter('A;I.1.1;;\nB;I.1.2;;\n', {
      ...config,
      hasHeader: false,
    });
    assert.equal(removedCount, 0);
    assert.equal(keptCount, 2);
  });
});
