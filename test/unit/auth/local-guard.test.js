import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLoginGuard, verifyPassword } from '../../../src/server/auth/local.js';

describe('verifyPassword', () => {
  it('accepts the exact password only', () => {
    assert.equal(verifyPassword('correct horse battery', 'correct horse battery'), true);
    assert.equal(verifyPassword('correct horse battery!', 'correct horse battery'), false);
    assert.equal(verifyPassword('correct', 'correct horse battery'), false);
  });

  it('refuses a missing or non-string password', () => {
    assert.equal(verifyPassword(undefined, 'secret-password'), false);
    assert.equal(verifyPassword(12345, 'secret-password'), false);
  });
});

describe('login guard', () => {
  it('locks an address after the maximum number of failures', () => {
    let clock = 0;
    const guard = createLoginGuard({ maxFailures: 3, lockoutMs: 1000, now: () => clock });
    guard.fail('1.2.3.4');
    guard.fail('1.2.3.4');
    assert.equal(guard.check('1.2.3.4').locked, false);
    guard.fail('1.2.3.4');
    const state = guard.check('1.2.3.4');
    assert.equal(state.locked, true);
    assert.equal(state.retryAfterSeconds, 1);
  });

  it('unlocks when the lockout has passed', () => {
    let clock = 0;
    const guard = createLoginGuard({ maxFailures: 1, lockoutMs: 1000, now: () => clock });
    guard.fail('1.2.3.4');
    assert.equal(guard.check('1.2.3.4').locked, true);
    clock = 1001;
    assert.equal(guard.check('1.2.3.4').locked, false);
  });

  it('does not affect other addresses', () => {
    const guard = createLoginGuard({ maxFailures: 1, lockoutMs: 1000, now: () => 0 });
    guard.fail('1.1.1.1');
    assert.equal(guard.check('2.2.2.2').locked, false);
  });

  it('a success clears the failure count', () => {
    const guard = createLoginGuard({ maxFailures: 2, lockoutMs: 1000, now: () => 0 });
    guard.fail('1.1.1.1');
    guard.succeed('1.1.1.1');
    guard.fail('1.1.1.1');
    assert.equal(guard.check('1.1.1.1').locked, false);
  });
});
