// Which tenant and graveyard an MCP grant may use. Shared by the public search and the
// mapping tools.
import { withTenant, withTenantSlug } from '../db/withTenant.js';
import { SLUG_PATTERN } from '../services/tenancy.js';

/**
 * Tenant row when the grant may use it: slug known, MCP enabled, not blocked
 * for this grant. Anything else is the same null, so the caller cannot tell
 * the cases apart.
 * @param {{ pool: import('pg').Pool, grantId: string | null }} ctx
 * @param {string} slug
 */
export async function enabledTenant(ctx, slug) {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) return null;
  const { rows } = await withTenantSlug(ctx.pool, slug, (client) =>
    client.query(
      'SELECT id, slug, name, mcp_enabled, public_base_url FROM tenants WHERE slug = $1',
      [slug],
    ),
  );
  const tenant = rows[0];
  if (!tenant?.mcp_enabled) return null;
  const blocked = await withTenant(ctx.pool, tenant.id, (client) =>
    client.query('SELECT 1 FROM mcp_tenant_blocks WHERE grant_id = $1', [ctx.grantId]),
  );
  return blocked.rowCount ? null : tenant;
}

/**
 * Counts one call of a grant for a tenant, inside the tenant transaction. The tenant
 * admin's list of grants, where a grant can be blocked, shows the grants counted here.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} tenantId
 * @param {string} grantId
 */
export function recordMcpUse(client, tenantId, grantId) {
  return client.query(
    `INSERT INTO mcp_usage (tenant_id, grant_id, day, calls)
     VALUES ($1, $2, current_date, 1)
     ON CONFLICT (tenant_id, grant_id, day) DO UPDATE SET calls = mcp_usage.calls + 1`,
    [tenantId, grantId],
  );
}
