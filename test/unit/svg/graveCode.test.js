import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatGraveCode, parseGraveCode } from '../../../src/shared/svg/index.js';

test('parseGraveCode accepts section.line.place and section.line.place.slot', () => {
  assert.deepEqual(parseGraveCode('II.12.7'), {
    ok: true,
    value: { section: 'II', line: 12, place: 7, slot: null },
  });
  assert.deepEqual(parseGraveCode('II.12.7.a'), {
    ok: true,
    value: { section: 'II', line: 12, place: 7, slot: 'a' },
  });
  assert.deepEqual(parseGraveCode('3B.1.10.b').value, {
    section: '3B',
    line: 1,
    place: 10,
    slot: 'b',
  });
});

test('parseGraveCode rejects slot c, uppercase slots and digit slots', () => {
  for (const code of ['II.12.7.c', 'II.12.7.A', 'II.12.7.1']) {
    const result = parseGraveCode(code);
    assert.equal(result.ok, false, code);
    assert.equal(result.error, 'slot', code);
  }
});

test('parseGraveCode rejects zero, negative, fractional and leading-zero numbers', () => {
  assert.equal(parseGraveCode('II.0.7').error, 'line');
  assert.equal(parseGraveCode('II.12.0').error, 'place');
  assert.equal(parseGraveCode('II.-1.7').error, 'line');
  assert.equal(parseGraveCode('II.1.2.5').error, 'slot');
  assert.equal(parseGraveCode('II.012.7').error, 'line');
  assert.equal(parseGraveCode('II.12.7.5').error, 'slot');
});

test('parseGraveCode rejects bad sections and wrong part counts', () => {
  assert.equal(parseGraveCode('I-I.1.1').error, 'section');
  assert.equal(parseGraveCode('II.12').error, 'format');
  assert.equal(parseGraveCode('II.12.7.a.b').error, 'format');
  assert.equal(parseGraveCode('').error, 'format');
  assert.equal(parseGraveCode(null).error, 'not_a_string');
});

test('parseGraveCode errors carry a message', () => {
  const result = parseGraveCode('II.12.7.c');
  assert.equal(typeof result.message, 'string');
  assert.ok(result.message.length > 0);
});

test('formatGraveCode writes the canonical form and round-trips with parseGraveCode', () => {
  assert.deepEqual(formatGraveCode({ section: 'II', line: 12, place: 7, slot: 'b' }), {
    ok: true,
    value: 'II.12.7.b',
  });
  assert.deepEqual(formatGraveCode({ section: 'II', line: 12, place: 7 }), {
    ok: true,
    value: 'II.12.7',
  });
  const parsed = parseGraveCode('II.12.7.a');
  assert.equal(formatGraveCode(parsed.value).value, 'II.12.7.a');
});

test('formatGraveCode rejects invalid values as errors, not exceptions', () => {
  assert.equal(formatGraveCode({ section: 'II', line: 0, place: 1 }).error, 'line');
  assert.equal(formatGraveCode({ section: 'II', line: 1, place: 1.5 }).error, 'place');
  assert.equal(formatGraveCode({ section: 'II', line: 1, place: 1, slot: 'c' }).error, 'slot');
  assert.equal(formatGraveCode({ section: 'I.I', line: 1, place: 1 }).error, 'section');
  assert.equal(formatGraveCode(null).error, 'format');
});
