// Database reads for the TDM notice and policy. Both go through the
// SECURITY DEFINER functions of migration 008, which return only what the
// public responses already expose.

/**
 * Rights texts, contact and policy URL of one tenant, or null when the tenant
 * does not exist.
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenant
 * @returns {Promise<{ tenant_slug: string, tenant_name: string, rights_holder_name: string | null,
 *   rights_holder_email: string | null, tdm_policy_url: string | null,
 *   grave_data_notice: string | null, grave_data_request: string | null,
 *   grave_data_notice_sv: string | null, grave_data_notice_en: string | null,
 *   grave_data_request_sv: string | null, grave_data_request_en: string | null } | null>}
 */
export async function loadTenantRights(pool, tenant) {
  const { rows } = await pool.query('SELECT * FROM tenant_rights($1)', [tenant]);
  return rows[0] ?? null;
}

/**
 * Every tenant slug with its custom policy URL (null when none).
 * @param {import('pg').Pool} pool
 * @returns {Promise<Array<{ tenant_slug: string, tdm_policy_url: string | null }>>}
 */
export async function listTenantPolicies(pool) {
  const { rows } = await pool.query('SELECT tenant_slug, tdm_policy_url FROM tdm_tenant_index()');
  return rows;
}
