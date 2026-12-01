import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTokenBucket } from '../../../src/server/middleware/rateLimit.js';

/** A clock the test moves by hand. */
function clock(start = 0) {
  let now = start;
  return { now: () => now, advance: (ms) => (now += ms) };
}

describe('token bucket', () => {
  it('allows the capacity in a burst, then refuses with a Retry-After in seconds', () => {
    const time = clock();
    const bucket = createTokenBucket({ capacity: 3, windowMs: 60_000, now: time.now });
    assert.equal(bucket.take('ip').allowed, true);
    assert.equal(bucket.take('ip').allowed, true);
    assert.equal(bucket.take('ip').allowed, true);
    const refused = bucket.take('ip');
    assert.equal(refused.allowed, false);
    // One token comes back every 20 s for 3 per minute.
    assert.equal(refused.retryAfter, 20);
  });

  it('refills over time, up to the capacity and no further', () => {
    const time = clock();
    const bucket = createTokenBucket({ capacity: 2, windowMs: 2_000, now: time.now });
    bucket.take('ip');
    bucket.take('ip');
    assert.equal(bucket.take('ip').allowed, false);
    time.advance(1_000);
    assert.equal(bucket.take('ip').allowed, true);
    time.advance(60_000);
    assert.equal(bucket.take('ip').allowed, true);
    assert.equal(bucket.take('ip').allowed, true);
    assert.equal(bucket.take('ip').allowed, false, 'never more than capacity');
  });

  it('keeps separate buckets per key', () => {
    const time = clock();
    const bucket = createTokenBucket({ capacity: 1, windowMs: 60_000, now: time.now });
    assert.equal(bucket.take('a').allowed, true);
    assert.equal(bucket.take('a').allowed, false);
    assert.equal(bucket.take('b').allowed, true);
  });

  it('drops idle buckets when it is full, so memory stays bounded', () => {
    const time = clock();
    const bucket = createTokenBucket({ capacity: 1, windowMs: 1_000, maxKeys: 2, now: time.now });
    bucket.take('a');
    bucket.take('b');
    time.advance(5_000);
    // A new key arrives while the table is full: the idle ones go.
    assert.equal(bucket.take('c').allowed, true);
    assert.equal(bucket.take('a').allowed, true, 'a was dropped, so it starts full again');
  });
});
