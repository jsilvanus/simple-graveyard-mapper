/**
 * In-memory token bucket per client key. Each key starts with `capacity`
 * tokens and gets back `capacity` tokens per `windowMs`. This is per process:
 * with several app instances each one has its own buckets.
 *
 * @param {{ capacity?: number, windowMs?: number, now?: () => number, maxKeys?: number }} [options]
 */
export function createTokenBucket({
  capacity = 120,
  windowMs = 60_000,
  now = () => Date.now(),
  maxKeys = 10_000,
} = {}) {
  const refillPerMs = capacity / windowMs;
  /** @type {Map<string, { tokens: number, last: number }>} */
  const buckets = new Map();

  /** Drops buckets that have been full for a whole window, so memory stays bounded. */
  function prune(at) {
    for (const [key, bucket] of buckets) {
      if (at - bucket.last >= windowMs) buckets.delete(key);
    }
  }

  return {
    /**
     * @param {string} key
     * @returns {{ allowed: boolean, retryAfter: number }} retryAfter in whole seconds
     */
    take(key) {
      const at = now();
      let bucket = buckets.get(key);
      if (!bucket) {
        if (buckets.size >= maxKeys) prune(at);
        bucket = { tokens: capacity, last: at };
        buckets.set(key, bucket);
      } else {
        bucket.tokens = Math.min(capacity, bucket.tokens + (at - bucket.last) * refillPerMs);
        bucket.last = at;
      }
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1;
        return { allowed: true, retryAfter: 0 };
      }
      const retryAfter = Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerMs / 1000));
      return { allowed: false, retryAfter };
    },
  };
}

/**
 * Express middleware that answers 429 with Retry-After when a client runs out.
 * The bucket key is the client IP unless `key` says otherwise (for example the
 * signed-in user, so one person cannot hide behind several addresses).
 *
 * @param {{ capacity?: number, windowMs?: number, now?: () => number, maxKeys?: number,
 *   key?: (req: import('express').Request) => string | undefined }} [options]
 * @returns {import('express').RequestHandler}
 */
export function rateLimit(options = {}) {
  const { key = (req) => req.ip, ...bucketOptions } = options;
  const bucket = createTokenBucket(bucketOptions);
  return (req, res, next) => {
    const result = bucket.take(key(req) ?? 'unknown');
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfter));
      res.status(429).json({ error: 'Too many requests' });
      return;
    }
    next();
  };
}
