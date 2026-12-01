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

  it('replacing: a matched grave is kept (existing), a hidden one stays hidden', () => {
    const graves = [
      { id: 'g1', grave_code: 'I.1.1', name: 'A', status: 'active', section: 'I', line: 1 },
      { id: 'g2', grave_code: 'I.1.2', name: 'B', status: 'hidden', section: 'I', line: 1 },
      { id: 'g3', grave_code: 'I.2.1', name: 'C', status: 'active', section: 'I', line: 2 },
    ];
    const result = run({
      type: 'replacing',
      rawRows: [raw(2, 'A', 'I.1.1', '', ''), raw(3, 'B', 'I.1.2', '', '')],
      graves,
    });
    assert.equal(result.rows.find((r) => r.rowNumber === 2).outcome, 'existing');
    assert.equal(result.rows.find((r) => r.rowNumber === 3).outcome, 'existing');
    assert.equal(result.counts.missing, 0, 'line 2 is out of scope');
    assert.deepEqual(result.lines, [['I', 1]]);
  });

  it('replacing: a grave on a file line that the file lacks is missing', () => {
    const graves = [
      { id: 'g1', grave_code: 'I.1.1', name: 'A', status: 'active', section: 'I', line: 1 },
      { id: 'g2', grave_code: 'I.1.2', name: 'B', status: 'hidden', section: 'I', line: 1 },
      { id: 'g3', grave_code: 'I.2.1', name: 'C', status: 'active', section: 'I', line: 2 },
    ];
    const result = run({
      type: 'replacing',
      rawRows: [raw(2, 'A', 'I.1.1', '', '')],
      graves,
    });
    assert.deepEqual(
      result.missing.map((m) => m.grave_id),
      ['g2'],
      'hidden graves count as missing; line 2 is out of scope',
    );
    assert.equal(result.counts.missing, 1);
  });

  it('full: every grave of the graveyard not in the file is missing', () => {
    const graves = [
      { id: 'g1', grave_code: 'I.1.1', name: 'A', status: 'active', section: 'I', line: 1 },
      { id: 'g3', grave_code: 'I.2.1', name: 'C', status: 'active', section: 'I', line: 2 },
    ];
    const result = run({ type: 'full', rawRows: [raw(2, 'A', 'I.1.1', '', '')], graves });
    assert.deepEqual(
      result.missing.map((m) => m.grave_id),
      ['g3'],
    );
  });

  it('a removed row makes its grave missing', () => {
    const graves = [
      { id: 'g1', grave_code: 'I.1.1', name: 'A', status: 'active', section: 'I', line: 1 },
    ];
    const result = run({ type: 'full', rawRows: [raw(2, 'A', 'I.1.1', 'VANHA', '')], graves });
    assert.equal(result.missing.length, 1);
  });

  it('detects a possible change when the file gives the code another name', () => {
    const graves = [
      { id: 'g1', grave_code: 'I.1.1', name: 'Vanha', status: 'active', section: 'I', line: 1 },
    ];
    const result = run({ type: 'full', rawRows: [raw(2, 'Uusi', 'I.1.1', '', '')], graves });
    assert.equal(result.missing[0].possible_change_name, 'Uusi');
    assert.equal(result.counts.possible_change, 1);
  });

  it('additive reports not_in_file and never a missing grave', () => {
    const graves = [
      { id: 'g1', grave_code: 'I.1.1', name: 'A', status: 'active', section: 'I', line: 1 },
    ];
    const result = run({ type: 'additive', rawRows: [], graves });
    assert.equal(result.counts.not_in_file, 1);
    assert.equal(result.counts.missing, 0);
    assert.deepEqual(result.missing, []);
  });

  it('matched graves with a changed date are counted as to_update', () => {
    const graves = [
      {
        id: 'g1',
        grave_code: 'I.1.1',
        name: 'A',
        status: 'active',
        section: 'I',
        line: 1,
        birth_year: 1900,
      },
    ];
    const withDate = (birth_year) => ({
      ...adapter,
      normalise: () => ({
        ok: true,
        row: { grave_code: 'I.1.1', name: 'A', section: 'I', line: 1, place: 1, birth_year },
      }),
    });
    const result = classify({
      rawRows: [raw(2, 'x')],
      adapter: withDate(1901),
      config,
      type: 'full',
      denied: new Set(),
      graves,
      mappedLines: null,
    });
    assert.equal(result.counts.to_update, 1);
    assert.equal(result.counts.missing, 0);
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
