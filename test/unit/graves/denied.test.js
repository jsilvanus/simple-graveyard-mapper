import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { codesCoveredBy, denyKeysFor, isDenied } from '../../../src/server/graves/denied.js';

describe('deny-list matching', () => {
  it('a code without a slot covers itself and both slots', () => {
    assert.deepEqual(codesCoveredBy('II.12.7'), ['II.12.7', 'II.12.7.a', 'II.12.7.b']);
  });

  it('a code with a slot covers only that slot', () => {
    assert.deepEqual(codesCoveredBy('II.12.7.a'), ['II.12.7.a']);
  });

  it('a slotted grave code is checked against itself and its slotless code', () => {
    assert.deepEqual(denyKeysFor('II.12.7.b'), ['II.12.7.b', 'II.12.7']);
    assert.deepEqual(denyKeysFor('II.12.7'), ['II.12.7']);
  });

  it('isDenied applies both directions of the rule', () => {
    const denied = new Set(['II.12.7', 'III.1.1.a']);
    assert.equal(isDenied(denied, 'II.12.7'), true);
    assert.equal(isDenied(denied, 'II.12.7.a'), true);
    assert.equal(isDenied(denied, 'II.12.7.b'), true);
    assert.equal(isDenied(denied, 'II.12.8'), false);
    assert.equal(isDenied(denied, 'III.1.1.a'), true);
    assert.equal(isDenied(denied, 'III.1.1.b'), false);
    assert.equal(
      isDenied(denied, 'III.1.1'),
      false,
      'a slotted denial does not cover the whole place',
    );
  });
});
