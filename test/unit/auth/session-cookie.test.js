import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cookiePath,
  hashSessionId,
  newSessionId,
  openValue,
  parseCookies,
  sealValue,
  SESSION_COOKIE,
} from '../../../src/server/auth/session.js';

const SECRET = 'unit-test-secret-of-sufficient-length-0123';

describe('session ids', () => {
  it('are 32 random bytes in base64url', () => {
    const id = newSessionId();
    assert.match(id, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(newSessionId(), id);
  });

  it('are stored only as a SHA-256 hex digest', () => {
    const id = newSessionId();
    assert.match(hashSessionId(id), /^[0-9a-f]{64}$/);
    assert.notEqual(hashSessionId(id), id);
  });
});

describe('signed cookie values', () => {
  it('open with the same secret and purpose', () => {
    const sealed = sealValue(SECRET, 'session', 'abc123');
    assert.equal(openValue(SECRET, 'session', sealed), 'abc123');
  });

  it('are refused when tampered with', () => {
    const sealed = sealValue(SECRET, 'session', 'abc123');
    assert.equal(openValue(SECRET, 'session', sealed.replace('abc123', 'abc124')), null);
  });

  it('are refused under another secret', () => {
    const sealed = sealValue(SECRET, 'session', 'abc123');
    assert.equal(openValue('a-different-secret-entirely-0123456789', 'session', sealed), null);
  });

  it('are refused under another purpose', () => {
    const sealed = sealValue(SECRET, 'oidc', 'abc123');
    assert.equal(openValue(SECRET, 'session', sealed), null);
  });

  it('are refused when malformed', () => {
    assert.equal(openValue(SECRET, 'session', ''), null);
    assert.equal(openValue(SECRET, 'session', 'no-dot-here'), null);
    assert.equal(openValue(SECRET, 'session', undefined), null);
  });
});

describe('parseCookies', () => {
  it('reads named cookies and ignores empty input', () => {
    assert.deepEqual(parseCookies(`a=1; ${SESSION_COOKIE}=x.y; b=two%20words`), {
      a: '1',
      [SESSION_COOKIE]: 'x.y',
      b: 'two words',
    });
    assert.deepEqual(parseCookies(undefined), {});
  });

  it('keeps the first value when a name repeats', () => {
    assert.equal(parseCookies('a=first; a=second').a, 'first');
  });
});

describe('cookiePath', () => {
  it('is / for a root base URL', () => {
    assert.equal(cookiePath('https://sigma.example.org'), '/');
    assert.equal(cookiePath('https://sigma.example.org/'), '/');
  });

  it('is the prefix for a base URL with a path', () => {
    assert.equal(cookiePath('https://example.org/sigma/'), '/sigma');
  });
});
