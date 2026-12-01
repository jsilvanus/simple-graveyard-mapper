import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classify } from '../../../src/server/import/classify.js';
import {
  defaultConfig,
  normaliseCells,
  isRemoved,
} from '../../../src/shared/import/hauta-prime.js';

const config = defaultConfig();
const adapter = {
  isRemovedRow: (raw, cfg) => isRemoved(raw.cells, cfg),
  normalise: (raw, cfg) => normaliseCells(raw.cells, cfg),
};
const raw = (rowNumber, ...cells) => ({ rowNumber, cells });

function run(overrides) {
  return classify({
    rawRows: [],
    adapter,
    config,
    type: 'additive',
    denied: new Set(),
    graves: [],
    mappedLines: null,
    ...overrides,
  });
}

describe('dry-run classification', () => {
  it('gives every outcome, and the counts add up', () => {
    const result = run({
      rawRows: [
        raw(2, 'Kuusisto', 'II.12.7a', '', ''),
        raw(3, 'Virtanen', 'II.12.7b', '', ''),
        raw(4, 'Virtanen', 'II.12.7b', '', ''),
        raw(5, 'Korhonen', 'II.12.8', '', ''),
        raw(6, 'Lahtinen', 'II.12.9', 'VANHA', ''),
        raw(7, 'Mäkinen', 'III.3.1', '', 'x'),
        raw(8, 'Nieminen', 'II.13.2.c', '', ''),
        raw(9, 'Salo', 'IV.1.1', '', ''),
      ],
      denied: new Set(['IV.1.1']),
      graves: [
        { grave_code: 'II.12.8', name: 'Korhonen', status: 'active', section: 'II', line: 12 },
      ],
    });
    assert.deepEqual(
      result.rows.map((r) => r.outcome),
      ['to_insert', 'to_insert', 'duplicate', 'existing', 'invalid', 'denied'],
    );
    assert.equal(result.counts.received, 8);
    assert.equal(result.counts.removed_server, 2);
    assert.equal(result.counts.invalid, 1);
    assert.equal(result.counts.denied, 1);
    assert.equal(result.counts.duplicates, 1);
    assert.equal(result.counts.existing, 1);
    assert.equal(result.counts.to_insert, 2);
    const total =
      result.counts.removed_server +
      result.counts.invalid +
      result.counts.denied +
      result.counts.duplicates +
      result.counts.existing +
      result.counts.to_insert;
    assert.equal(total, result.counts.received);
  });

  it('never stores a removed row', () => {
    const result = run({ rawRows: [raw(2, 'Poistettu', 'II.1.1', 'VANHA', '')] });
    assert.equal(result.rows.length, 0);
    assert.equal(result.counts.removed_server, 1);
  });

  it('additive never treats an existing grave as new, hidden or not', () => {
    const result = run({
      rawRows: [raw(2, 'A', 'I.1.1', '', '')],
      graves: [{ grave_code: 'I.1.1', name: 'A', status: 'hidden', section: 'I', line: 1 }],
    });
    assert.equal(result.counts.existing, 1);
    assert.equal(result.counts.to_insert, 0);
  });

  it('replacing: an active grave on a file line is replaced, a hidden one stays excluded', () => {
    const graves = [
      { grave_code: 'I.1.1', name: 'A', status: 'active', section: 'I', line: 1 },
      { grave_code: 'I.1.2', name: 'B', status: 'hidden', section: 'I', line: 1 },
      { grave_code: 'I.2.1', name: 'C', status: 'active', section: 'I', line: 2 },
    ];
    const result = run({
      type: 'replacing',
      rawRows: [raw(2, 'A', 'I.1.1', '', ''), raw(3, 'B', 'I.1.2', '', '')],
      graves,
    });
    assert.equal(result.rows.find((r) => r.rowNumber === 2).outcome, 'to_insert');
    assert.equal(result.rows.find((r) => r.rowNumber === 3).outcome, 'existing');
    assert.equal(result.counts.to_replace, 1, 'only the active grave on line 1');
    assert.deepEqual(result.lines, [['I', 1]]);
  });

  it('flags lines that are not on the published map, as a warning only', () => {
    const result = run({
      rawRows: [raw(2, 'A', 'I.1.1', '', ''), raw(3, 'B', 'I.9.1', '', '')],
      mappedLines: new Set(['I\u00011']),
    });
    assert.equal(result.counts.to_insert, 2);
    assert.equal(result.counts.line_not_on_map, 1);
    assert.equal(result.rows[1].row.line_not_on_map, true);
  });
});

describe('dry-run classification with wildcard deny entries (P12b)', () => {
  it('a wildcard on the deny list marks every row it covers as denied', () => {
    const result = run({
      rawRows: [
        raw(2, 'Kuusisto', 'II.12.7a', '', ''),
        raw(3, 'Korhonen', 'II.12.8', '', ''),
        raw(4, 'Salo', 'II.13.2a', '', ''),
        raw(5, 'Lahtinen', 'III.3.1', '', ''),
      ],
      denied: new Set(['II.12.*', 'III.3.1']),
    });
    const outcomes = Object.fromEntries(result.rows.map((r) => [r.rowNumber, r.outcome]));
    assert.equal(outcomes[2], 'denied');
    assert.equal(outcomes[3], 'denied');
    assert.equal(outcomes[4], 'to_insert');
    assert.equal(outcomes[5], 'denied');
    assert.equal(result.counts.denied, 3);
  });
});
