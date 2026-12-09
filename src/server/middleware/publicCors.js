/**
 * CORS for the public API only (mounted under /api/public). The allowed
 * origins come from CORS_ORIGINS and are matched exactly: no wildcards, no
 * trailing-slash tolerance, and the "null" origin is never allowed. Responses
 * never carry credentials headers, and only GET (and HEAD) are accepted.
 */

/**
 * @param {unknown} origin the Origin request header
 * @param {Iterable<string>} allowed exact origins
 * @returns {string | null} the origin to echo back, or null when it is not allowed
 */
export function matchAllowedOrigin(origin, allowed) {
  if (typeof origin !== 'string' || origin.length === 0) return null;
  const set = allowed instanceof Set ? allowed : new Set(allowed);
  return set.has(origin) ? origin : null;
}

/**
 * @param {readonly string[]} origins CORS_ORIGINS, already validated as exact origins
 * @returns {import('express').RequestHandler}
 */
export function publicCors(origins) {
  const allowed = new Set(origins);

  return (req, res, next) => {
    res.append('Vary', 'Origin');
    const origin = matchAllowedOrigin(req.get('Origin'), allowed);
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Expose-Headers', 'ETag, Retry-After');
    }

    if (req.method === 'OPTIONS') {
      if (origin) {
        res.set('Access-Control-Allow-Methods', 'GET, HEAD');
        res.set('Access-Control-Allow-Headers', 'If-None-Match, X-Sigma-Gate-Token');
        res.set('Access-Control-Max-Age', '600');
        res.status(204).end();
        return;
      }
      res.status(405).set('Allow', 'GET, HEAD').json({ error: 'Method not allowed' });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).set('Allow', 'GET, HEAD').json({ error: 'Method not allowed' });
      return;
    }
    next();
  };
}
