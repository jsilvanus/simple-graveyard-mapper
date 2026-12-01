import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  defaultConfig,
  mapSlot,
  normaliseCells,
  readRows,
} from '../../../src/shared/import/hauta-prime.js';
import { configSchema } from '../../../src/server/import/adapters/hauta-prime.js';

const config = defaultConfig();

describe('Hauta-Prime slot mapping', () => {
  it('maps a trailing .a / .b / a / b suffix to the canonical slot', () => {
    assert.deepEqual(mapSlot('II.12.7.a', config), { ok: true, code: 'II.12.7.a' });
    assert.deepEqual(mapSlot('II.12.7a', config), { ok: true, code: 'II.12.7.a' });
    assert.deepEqual(mapSlot('II.12.7B', config), { ok: true, code: 'II.12.7.b' });
    assert.deepEqual(mapSlot('II.12.7.A', config), { ok: true, code: 'II.12.7.a' });
  });

  it('leaves codes without a slot suffix as given', () => {
    assert.deepEqual(mapSlot('II.12.7', config), { ok: true, code: 'II.12.7' });
  });

  it('does not treat a suffix as a slot when the rest is not section.line.place', () => {
    assert.deepEqual(mapSlot('II.12a', config), { ok: true, code: 'II.12a' });
  });

  it('uses a custom pattern when configured', () => {
    const custom = {
      ...defaultConfig(),
      slot: { pattern: '^(.*?)-(\\d)$', map: { 1: 'a', 2: 'b' } },
    };
    assert.deepEqual(mapSlot('II.12.7-2', custom), { ok: true, code: 'II.12.7.b' });
    assert.deepEqual(mapSlot('II.12.7-3', custom), { ok: false, error: 'slot' });
  });
});

describe('Hauta-Prime normalisation', () => {
  it('normalises a row with slot and no dates', () => {
    const result = normaliseCells(['Kuusisto Liisa', 'II.12.7a', '', ''], config);
    assert.equal(result.ok, true);
    assert.deepEqual(result.row, {
      name: 'Kuusisto Liisa',
      grave_code: 'II.12.7.a',
      section: 'II',
      line: 12,
      place: 7,
      slot: 'a',
      birth_date: null,
      death_date: null,
      birth_year: null,
      death_year: null,
    });
  });

  it('reads configured date columns, and a bare year goes to the year field', () => {
    const dated = {
      ...defaultConfig(),
      columns: { ...defaultConfig().columns, birth_date: 5, death_date: 6 },
    };
    const full = normaliseCells(['N', 'I.1.1', '', '', '1.2.1900', '1950'], dated);
    assert.equal(full.ok, true);
    assert.equal(full.row.birth_date, '1900-02-01');
    assert.equal(full.row.birth_year, null);
    assert.equal(full.row.death_date, null);
    assert.equal(full.row.death_year, 1950);
  });

  it('reports invalid codes unchanged and never corrects them', () => {
    for (const code of ['II.0.7', 'II.12.07', 'II.12.7.c', 'II.12', 'II 12 7', 'II.12.a']) {
      const result = normaliseCells(['N', code], config);
      assert.equal(result.ok, false, code);
      assert.equal(result.grave_code_raw, code);
    }
  });

  it('reports missing names and codes', () => {
    assert.equal(normaliseCells(['  ', 'I.1.1'], config).error, 'name_missing');
    assert.equal(normaliseCells(['N', ''], config).error, 'code_missing');
  });

  it('reports an invalid date instead of storing it', () => {
    const dated = { ...defaultConfig(), columns: { ...defaultConfig().columns, birth_date: 3 } };
    assert.equal(normaliseCells(['N', 'I.1.1', '31.2.1900'], dated).error, 'birth_date');
  });
});

describe('Hauta-Prime file reading', () => {
  it('skips the header row when configured', () => {
    const { header, rows } = readRows('Nimi;Hauta\nA;I.1.1\nB;I.1.2\n', config);
    assert.deepEqual(header, ['Nimi', 'Hauta']);
    assert.deepEqual(
      rows.map((row) => row.rowNumber),
      [2, 3],
    );
  });

  it('keeps the first row when there is no header', () => {
    const { header, rows } = readRows('A;I.1.1\n', { ...config, hasHeader: false });
    assert.equal(header, null);
    assert.equal(rows.length, 1);
  });
});

describe('Hauta-Prime config schema', () => {
  it('accepts the default config', () => {
    assert.equal(configSchema.safeParse(defaultConfig()).success, true);
  });

  it('refuses a slot pattern without two capture groups', () => {
    const bad = { ...defaultConfig(), slot: { pattern: '^(.*)$', map: { a: 'a' } } };
    assert.equal(configSchema.safeParse(bad).success, false);
  });

  it('refuses unknown keys and mapped values other than a or b', () => {
    assert.equal(configSchema.safeParse({ ...defaultConfig(), extra: 1 }).success, false);
    const bad = { ...defaultConfig(), slot: { pattern: '^(.*?)[.]?([ab])$', map: { a: 'x' } } };
    assert.equal(configSchema.safeParse(bad).success, false);
  });

  it('refuses a column outside 1-50', () => {
    const bad = { ...defaultConfig(), columns: { ...defaultConfig().columns, name: 0 } };
    assert.equal(configSchema.safeParse(bad).success, false);
  });
});

describe('sample fixture', () => {
  it('reads every line of the sample file', async () => {
    const { readFileSync } = await import('node:fs');
    const text = readFileSync(
      new URL('../../fixtures/import/hauta-prime-sample.csv', import.meta.url),
      'utf8',
    );
    const { rows } = readRows(text, config);
    assert.equal(rows.length, 12);
  });
});
