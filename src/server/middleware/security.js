import helmet from 'helmet';

/**
 * Admin and every other HTML response: same-origin resources only, no inline
 * script or style, and never framed. The public map pages override the
 * frame-ancestors directive (see routes/publicPages.js).
 */
export const DEFAULT_CSP_DIRECTIVES = Object.freeze({
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  // The editor uses dynamically generated inline styles for canvas controls.
  // Scripts remain restricted to same-origin files.
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:', 'blob:'],
  connectSrc: ["'self'"],
  fontSrc: ["'self'"],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
  frameAncestors: ["'none'"],
});

/** Browser features Sigma never uses. Each is switched off for every origin. */
export const PERMISSIONS_POLICY =
  'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), ' +
  'microphone=(), payment=(), usb=()';

/** One year. Only sent in production, where the app is served over HTTPS. */
export const HSTS_MAX_AGE_SECONDS = 31_536_000;

/**
 * Security headers for every response. Helmet supplies the baseline; the
 * values that differ from its defaults are set here on purpose:
 * - CSP without 'unsafe-inline' and without the default `upgrade-insecure-requests`;
 * - no X-Frame-Options (frame-ancestors is the control, and public pages must be framable);
 * - Referrer-Policy strict-origin-when-cross-origin;
 * - Permissions-Policy with every unused feature disabled;
 * - HSTS only in production.
 *
 * @param {{ isProduction: boolean }} options
 * @returns {import('express').RequestHandler}
 */
export function securityHeaders({ isProduction }) {
  const helmetMiddleware = helmet({
    contentSecurityPolicy: { useDefaults: false, directives: DEFAULT_CSP_DIRECTIVES },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: isProduction
      ? { maxAge: HSTS_MAX_AGE_SECONDS, includeSubDomains: false }
      : false,
    xFrameOptions: false,
    crossOriginEmbedderPolicy: false,
  });
  return (req, res, next) => {
    res.set('Permissions-Policy', PERMISSIONS_POLICY);
    helmetMiddleware(req, res, next);
  };
}
