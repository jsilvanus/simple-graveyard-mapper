// Content-Security-Policy for the consent page. form-action also governs the
// redirect a form submission ends in, so the OAuth client's redirect origin
// must be listed, or approving silently does nothing in the browser.
import { escapeHtml } from '../routes/publicPages.js';

/**
 * @param {string[]} [formAction] extra form-action sources (redirect origins)
 * @returns {string}
 */
export function consentCsp(formAction = []) {
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    `form-action ${["'self'", ...formAction].join(' ')}`,
  ].join('; ');
}

/**
 * The CSP source of a redirect URI: its origin, or its scheme for custom
 * schemes, whose origin is opaque.
 * @param {string} uri
 * @returns {string}
 */
export function redirectSource(uri) {
  const url = new URL(uri);
  return url.origin === 'null' ? url.protocol : url.origin;
}

export { escapeHtml };
