import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectDelimiter, parseCsv, writeCsv } from '../../../src/shared/import/csv.js';

describe('CSV reader', () => {
  it('ignores a UTF-8 byte order mark', () => {
    const { rows } = parseCsv('﻿a;b\n1;2\n');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('reads semicolon files', () => {
    const { delimiter, rows } = parseCsv('a;b;c\n1;2;3\n');
    assert.equal(delimiter, ';');
    assert.deepEqual(rows[1], ['1', '2', '3']);
  });

  it('reads comma files, detected from the first line', () => {
    const { delimiter, rows } = parseCsv('a,b\n1,2\n');
    assert.equal(delimiter, ',');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('does not let commas inside quotes decide the delimiter', () => {
    assert.equal(detectDelimiter('"Virta, Matti";II.1.2\n'), ';');
  });

  it('handles quoted fields with delimiters, escaped quotes and line breaks', () => {
    const { rows } = parseCsv('"Virta, ""Matti""";x\r\n"rivi\nkaksi";y\r\n');
    assert.deepEqual(rows, [
      ['Virta, "Matti"', 'x'],
      ['rivi\nkaksi', 'y'],
    ]);
  });

  it('skips blank lines and accepts CRLF', () => {
    const { rows } = parseCsv('a;b\r\n\r\n\r\nc;d\r\n');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('keeps empty cells', () => {
    assert.deepEqual(parseCsv('a;;c\n').rows, [['a', '', 'c']]);
  });

  it('round-trips through the writer', () => {
    const rows = [
      ['Virta, "M"', 'II.1.2.a', ''],
      ['x;y', 'z', ''],
    ];
    const { rows: back } = parseCsv(writeCsv(rows));
    assert.deepEqual(back, rows);
  });

  it('detects tab-delimited files and keeps commas inside cells', () => {
    const { delimiter, rows } = parseCsv(
      'Lista\t\nNimi\tHauta\nSURNAME, FRONTNAME\tR,  2,   33,   21, 21\n',
    );
    assert.equal(delimiter, '\t');
    assert.deepEqual(rows[2], ['SURNAME, FRONTNAME', 'R,  2,   33,   21, 21']);
  });

  it('preserves blank lines when keepEmptyRows is true', () => {
    const { rows } = parseCsv('a\tb\n\nc\td\n', { keepEmptyRows: true });
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[1], ['']);
  });
});
