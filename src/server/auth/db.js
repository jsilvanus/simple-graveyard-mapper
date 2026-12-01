import { withTenantSlug } from '../db/withTenant.js';

/**
 * Runs fn in one transaction after setting transaction-local settings. Settings
 * are discarded at COMMIT or ROLLBACK. Mirrors withTenant.js for auth settings.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {[string, string][]} settings
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function inTransaction(pool, settings, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [name, value] of settings) {
      await client.query('SELECT set_config($1, $2, true)', [name, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs fn with the signed-in user's subject set, so the user's own grants are
 * readable (grants_self policy).
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {string} sub
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 */
export function withUserSub(pool, sub, fn) {
  return inTransaction(pool, [['app.user_sub', sub]], fn);
}

/**
 * Runs fn as platform admin: every tenant row is readable. Writes that touch a
 * tenant still need app.tenant_id set by the caller.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 */
export function withPlatformAdmin(pool, fn) {
  return inTransaction(pool, [['app.platform_admin', 'true']], fn);
}

/**
 * @param {import('pg').Pool} pool
 * @param {string} slug tenant slug
 * @returns {Promise<{ id: string, slug: string, name: string } | null>}
 */
export function findTenantBySlug(pool, slug) {
  return withTenantSlug(pool, slug, async (client) => {
    const { rows } = await client.query('SELECT id, slug, name FROM tenants WHERE slug = $1', [
      slug,
    ]);
    return rows[0] ?? null;
  });
}

/**
 * Resolves tenant and graveyard slugs through the resolve_graveyard() function,
 * which clears the lookup setting when it returns.
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenantSlug
 * @param {string} graveyardSlug
 * @returns {Promise<{ tenantId: string, graveyardId: string, graveyardName: string } | null>}
 */
export async function resolveGraveyard(pool, tenantSlug, graveyardSlug) {
  const { rows } = await pool.query('SELECT * FROM resolve_graveyard($1, $2)', [
    tenantSlug,
    graveyardSlug,
  ]);
  const row = rows[0];
  if (!row) return null;
  return {
    tenantId: row.tenant_id,
    graveyardId: row.graveyard_id,
    graveyardName: row.graveyard_name,
  };
}

/**
 * @param {import('pg').Pool} pool
 * @param {string} sub
 * @param {string} graveyardId
 * @returns {Promise<string[]>} rights granted to this user on this graveyard
 */
export async function grantRightsFor(pool, sub, graveyardId) {
  return withUserSub(pool, sub, async (client) => {
    const { rows } = await client.query(
      'SELECT rights FROM graveyard_grants WHERE graveyard_id = $1',
      [graveyardId],
    );
    return rows[0]?.rights ?? [];
  });
}
