/**
 * Hash routing for the admin app. Routes:
 *   #/                                  graveyard picker
 *   #/platform/tenants                  platform admin: manage tenants
 *   #/t/:tenant/manage                  tenant admin: manage graveyards
 *   #/t/:tenant/g/:graveyard/:page      a registered page (map, versions, rights, ...)
 * Anything else falls back to the picker.
 */

/**
 * @typedef {{ name: 'home' }
 *   | { name: 'platformTenants' }
 *   | { name: 'tenantManage', tenant: string }
 *   | { name: 'page', tenant: string, graveyard: string, page: string }} Route
 */

/**
 * @param {string} hash location.hash, with or without the leading '#'
 * @returns {Route}
 */
export function parseRoute(hash) {
  const path = String(hash ?? '').replace(/^#/, '');
  if (/^\/platform\/tenants\/?$/.test(path)) return { name: 'platformTenants' };
  const tm = /^\/t\/([^/]+)\/manage\/?$/.exec(path);
  if (tm) return { name: 'tenantManage', tenant: decodeURIComponent(tm[1]) };
  const m = /^\/t\/([^/]+)\/g\/([^/]+)\/([^/]+)\/?$/.exec(path);
  if (!m) return { name: 'home' };
  return {
    name: 'page',
    tenant: decodeURIComponent(m[1]),
    graveyard: decodeURIComponent(m[2]),
    page: decodeURIComponent(m[3]),
  };
}

/** @returns {string} */
export function platformTenantsHash() {
  return '#/platform/tenants';
}

/**
 * @param {string} tenant
 * @returns {string}
 */
export function tenantManageHash(tenant) {
  return `#/t/${encodeURIComponent(tenant)}/manage`;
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
