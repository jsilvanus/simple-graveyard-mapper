import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  denyKeysFor,
  denyKeysSql,
  entryCovers,
  isDenied,
  parseDenyEntry,
} from '../../../src/server/graves/denied.js';

describe('deny entries: parsing', () => {
  it('accepts grave codes and normalises them', () => {
    assert.deepEqual(parseDenyEntry('II.12.7'), { ok: true, value: 'II.12.7' });
    assert.deepEqual(parseDenyEntry(' II.12.7.a '), { ok: true, value: 'II.12.7.a' });
  });

  it('accepts wildcards at section, line and place level', () => {
    assert.deepEqual(parseDenyEntry('II.*'), { ok: true, value: 'II.*' });
    assert.deepEqual(parseDenyEntry('II.12.*'), { ok: true, value: 'II.12.*' });
  });

  it('stores a place wildcard as the place itself, so duplicates are caught', () => {
    assert.deepEqual(parseDenyEntry('II.12.7.*'), { ok: true, value: 'II.12.7' });
  });

  it('refuses wildcards that are not a trailing section, line or place', () => {
    for (const bad of ['*', '*.12.*', 'II.1*', 'II.*.7', 'II.*.7.*', 'II.12.7.a.*', 'II.12.*.a']) {
      const result = parseDenyEntry(bad);
      assert.equal(result.ok, false, bad);
      assert.equal(result.error, 'wildcard', bad);
    }
  });

  it('refuses malformed parts with the grave code error names', () => {
    assert.equal(parseDenyEntry('II.0.*').error, 'line');
    assert.equal(parseDenyEntry('II.12.07.*').error, 'place');
    assert.equal(parseDenyEntry('II.12.7.c').error, 'slot');
    assert.equal(parseDenyEntry('II.12').error, 'format');
    assert.equal(parseDenyEntry(7).error, 'not_a_string');
  });
});

describe('deny entries: keys and matching', () => {
  it('a 4-segment code is checked against itself, its slotless code and its wildcards', () => {
    assert.deepEqual(denyKeysFor('II.12.7.a'), [
      'II.12.7.a',
      'II.12.7',
      'II.12.7.*',
      'II.12.*',
      'II.*',
    ]);
  });

  it('a 3-segment code is checked against itself and its wildcards', () => {
    assert.deepEqual(denyKeysFor('II.12.7'), ['II.12.7', 'II.12.7.*', 'II.12.*', 'II.*']);
  });

  const cases = [
    ['II.*', 'II.1.1', true],
    ['II.*', 'II.12.7.b', true],
    ['II.*', 'III.1.1', false],
    ['II.12.*', 'II.12.1', true],
    ['II.12.*', 'II.12.7.a', true],
    ['II.12.*', 'II.120.1', false],
    ['II.12.*', 'II.1.12', false],
    ['II.12.7', 'II.12.7', true],
    ['II.12.7', 'II.12.7.a', true],
    ['II.12.7', 'II.12.8', false],
    ['II.12.7.a', 'II.12.7.a', true],
    ['II.12.7.a', 'II.12.7.b', false],
    ['II.12.7.a', 'II.12.7', false],
  ];
  for (const [entry, code, covered] of cases) {
    it(`${entry} ${covered ? 'covers' : 'does not cover'} ${code}`, () => {
      assert.equal(entryCovers(entry, code), covered);
      assert.equal(isDenied(new Set([entry]), code), covered);
    });
  }

  it('isDenied is false for an empty deny list', () => {
    assert.equal(isDenied(new Set(), 'II.12.7.a'), false);
  });

  it('denyKeysSql is a single array expression over the graves alias', () => {
    const sql = denyKeysSql('g');
    assert.match(sql, /^ARRAY\[/);
    assert.match(sql, /g\.grave_code/);
    assert.match(sql, /\]::text\[\]$/);
  });
});
