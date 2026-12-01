// Per-grant call limits for the MCP tools and resources, kept in memory per
// process (see docs/mcp.md). A grant that exceeds them gets a tool error
// with the seconds to wait.
import { createTokenBucket } from '../middleware/rateLimit.js';
import { RATE_LIMITS } from './terms.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {{ perMinute?: number, perDay?: number, now?: () => number }} [options]
 * @returns {{ take: (grantId: string) => { allowed: boolean, retryAfter: number } }}
 */
export function createGrantLimiter({
  perMinute = RATE_LIMITS.perMinute,
  perDay = RATE_LIMITS.perDay,
  now = () => Date.now(),
} = {}) {
  const minute = createTokenBucket({ capacity: perMinute, windowMs: MINUTE_MS, now });
  const day = createTokenBucket({ capacity: perDay, windowMs: DAY_MS, now });
  return {
    take(grantId) {
      const perMin = minute.take(grantId);
      if (!perMin.allowed) return perMin;
      const perDayResult = day.take(grantId);
      return perDayResult.allowed ? perDayResult : { ...perDayResult };
    },
  };
}
