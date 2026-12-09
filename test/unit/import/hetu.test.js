import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hetuToBirthDate } from '../../../src/shared/import/hetu.js';

describe('hetuToBirthDate', () => {
  it('converts 1800s, 1900s and 2000s HETUs to ISO dates', () => {
    assert.deepEqual(hetuToBirthDate('010299+123A'), {
      ok: true,
      kind: 'date',
      value: '1899-02-01',
    });
    assert.deepEqual(hetuToBirthDate('150645-123B'), {
      ok: true,
      kind: 'date',
      value: '1945-06-15',
    });
    assert.deepEqual(hetuToBirthDate('150645Y123B'), {
      ok: true,
      kind: 'date',
      value: '1945-06-15',
    });
    assert.deepEqual(hetuToBirthDate('030405A123C'), {
      ok: true,
      kind: 'date',
      value: '2005-04-03',
    });
  });

  it('treats blank values as missing', () => {
    assert.deepEqual(hetuToBirthDate(''), { ok: true, kind: 'none' });
    assert.deepEqual(hetuToBirthDate('   '), { ok: true, kind: 'none' });
  });

  it('rejects invalid formats and impossible calendar dates', () => {
    assert.deepEqual(hetuToBirthDate('not-a-hetu'), { ok: false, error: 'hetu_format' });
    assert.deepEqual(hetuToBirthDate('310290-123A'), { ok: false, error: 'hetu_date' });
  });
});
