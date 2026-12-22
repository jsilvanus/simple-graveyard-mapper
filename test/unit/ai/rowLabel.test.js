import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rowLabelOrNull } from '../../../src/shared/rowLabel.js';

describe('row labels', () => {
  it('keeps numbered labels as before', () => {
    for (const label of ['13', '14A', 'II 12', 'AB 7', '1234', ' 9 ']) {
      assert.equal(rowLabelOrNull(label), label.trim());
    }
  });

  it('keeps Roman numerals from I to XXXIX, with an optional letter', () => {
    for (const label of ['I', 'IV', 'IX', 'XII', 'XXXIX', 'XIIa', 'IVA', 'XXXIXB', 'IIIb']) {
      assert.equal(rowLabelOrNull(label), label, label);
    }
  });

  it('refuses Roman numerals above XXXIX and the letters that read as Roman digits', () => {
    for (const label of ['XL', 'XLA', 'XIL', 'L', 'XC', 'MM', 'VIX']) {
      assert.equal(rowLabelOrNull(label), null, label);
    }
  });

  it('refuses names and other words', () => {
    for (const label of ['Anna', 'MI', 'DI', 'Kapula 1', 'ABC 12', '', '   ', null, undefined]) {
      assert.equal(rowLabelOrNull(label), null, String(label));
    }
  });
});
