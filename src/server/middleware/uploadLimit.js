import { rateLimit } from './rateLimit.js';

/** Uploads per signed-in user per minute (asset, legacy SVG and graves import). */
export const UPLOAD_RATE_LIMIT = { capacity: 20, windowMs: 60_000 };

/** Limits upload routes per user, falling back to the IP for anonymous requests. */
export const uploadLimit = rateLimit({
  ...UPLOAD_RATE_LIMIT,
  key: (req) => (req.user?.sub ? `user:${req.user.sub}` : `ip:${req.ip ?? 'unknown'}`),
});
