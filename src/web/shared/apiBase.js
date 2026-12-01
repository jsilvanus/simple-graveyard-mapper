/** Slugs as the server accepts them (same rule as the tenancy service). */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The script names the embed can be loaded from: /embed.js and /embed/v1.js (or /embed/vN.js). */
const EMBED_SCRIPT_PATH = /^(.*)\/embed(?:\/v\d+)?\.js$/;

/**
 * The public API base for an embed script. The API lives beside the script:
 * the widget at https://host/prefix/embed/v1.js uses https://host/prefix/api/public.
 *
 * @param {string} scriptUrl absolute URL of the script element (its `src`)
 * @returns {string} absolute URL of the public API
 */
export function apiBaseFromScriptUrl(scriptUrl) {
  const url = new URL(scriptUrl);
  const match = EMBED_SCRIPT_PATH.exec(url.pathname);
  const prefix = match ? match[1] : '';
  return `${url.origin}${prefix}/api/public`;
}
