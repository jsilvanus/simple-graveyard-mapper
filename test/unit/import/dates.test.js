import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseDateCell } from '../../../src/shared/import/dates.js';

describe('date cells', () => {
  it('accepts d.m.yyyy with one or two digit day and month', () => {
    assert.deepEqual(parseDateCell('5.6.1930'), { ok: true, kind: 'date', value: '1930-06-05' });
    assert.deepEqual(parseDateCell('05.06.1930'), { ok: true, kind: 'date', value: '1930-06-05' });
  });

  it('accepts yyyy-mm-dd', () => {
    assert.deepEqual(parseDateCell('1930-06-05'), { ok: true, kind: 'date', value: '1930-06-05' });
  });

  it('keeps a bare year as a year and never completes it to a date', () => {
    assert.deepEqual(parseDateCell('1930'), { ok: true, kind: 'year', value: 1930 });
  });

  it('treats blank as no value', () => {
    assert.deepEqual(parseDateCell('  '), { ok: true, kind: 'none' });
  });

  it('rejects impossible calendar dates instead of correcting them', () => {
    assert.deepEqual(parseDateCell('31.2.2020'), { ok: false, error: 'date_value' });
    assert.deepEqual(parseDateCell('2020-02-30'), { ok: false, error: 'date_value' });
    assert.deepEqual(parseDateCell('2020-13-01'), { ok: false, error: 'date_value' });
  });

  it('rejects other formats', () => {
    for (const value of ['5/6/1930', '1930.6.5', 'kesäkuu 1930', '30']) {
      assert.deepEqual(parseDateCell(value), { ok: false, error: 'date_format' }, value);
    }
  });
});
