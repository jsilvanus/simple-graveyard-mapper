import { createHash, timingSafeEqual } from 'node:crypto';

export const LOCAL_MAX_FAILURES = 5;
export const LOCAL_LOCKOUT_MS = 15 * 60 * 1000;

/**
 * Compares two strings in constant time. Both are hashed first so the length
 * of the secret does not leak through an early return.
 *
 * @param {unknown} given
 * @param {string} expected
 * @returns {boolean}
 */
export function verifyPassword(given, expected) {
  const a = createHash('sha256')
    .update(typeof given === 'string' ? given : '')
    .digest();
  const b = createHash('sha256').update(expected).digest();
  const same = timingSafeEqual(a, b);
  return same && typeof given === 'string';
}

/**
 * Failed-login counter per client address. After LOCAL_MAX_FAILURES failures
 * the address is locked out for LOCAL_LOCKOUT_MS. Kept in memory, so it is per
 * process.
 *
 * @param {{ maxFailures?: number, lockoutMs?: number, now?: () => number }} [options]
 */
export function createLoginGuard({
  maxFailures = LOCAL_MAX_FAILURES,
  lockoutMs = LOCAL_LOCKOUT_MS,
  now = Date.now,
} = {}) {
  /** @type {Map<string, { failures: number, lockedUntil: number }>} */
  const entries = new Map();

  return {
    /**
     * @param {string} key client address
     * @returns {{ locked: boolean, retryAfterSeconds: number }}
     */
    check(key) {
      const entry = entries.get(key);
      if (!entry || entry.lockedUntil === 0) return { locked: false, retryAfterSeconds: 0 };
      const remaining = entry.lockedUntil - now();
      if (remaining <= 0) {
        entries.delete(key);
        return { locked: false, retryAfterSeconds: 0 };
      }
      return { locked: true, retryAfterSeconds: Math.ceil(remaining / 1000) };
    },
    /** @param {string} key */
    fail(key) {
      const entry = entries.get(key) ?? { failures: 0, lockedUntil: 0 };
      entry.failures += 1;
      if (entry.failures >= maxFailures) {
        entry.lockedUntil = now() + lockoutMs;
        entry.failures = 0;
      }
      entries.set(key, entry);
    },
    /** @param {string} key */
    succeed(key) {
      entries.delete(key);
    },
  };
}
