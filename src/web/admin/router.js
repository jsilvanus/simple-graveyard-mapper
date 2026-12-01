/**
 * Hash routing for the admin app. Routes:
 *   #/                                  graveyard picker
 *   #/t/:tenant/g/:graveyard/:page      a registered page (map, versions, ...)
 * Anything else falls back to the picker.
 */

/**
 * @typedef {{ name: 'home' } | { name: 'page', tenant: string, graveyard: string, page: string }} Route
 */

/**
 * @param {string} hash location.hash, with or without the leading '#'
 * @returns {Route}
 */
export function parseRoute(hash) {
  const path = String(hash ?? '').replace(/^#/, '');
  const m = /^\/t\/([^/]+)\/g\/([^/]+)\/([^/]+)\/?$/.exec(path);
  if (!m) return { name: 'home' };
  return {
    name: 'page',
    tenant: decodeURIComponent(m[1]),
    graveyard: decodeURIComponent(m[2]),
    page: decodeURIComponent(m[3]),
  };
}

/**
 * @param {string} tenant
 * @param {string} graveyard
 * @param {string} page
 * @returns {string} a hash link
 */
export function pageHash(tenant, graveyard, page) {
  return `#/t/${encodeURIComponent(tenant)}/g/${encodeURIComponent(graveyard)}/${page}`;
}
