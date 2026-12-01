const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs fn inside one transaction after setting transaction-local settings.
 * The settings vanish at COMMIT or ROLLBACK, so they never leak to the next
 * request that reuses the pooled connection.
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
 * Runs fn as the given tenant. Every tenant-owned table is filtered by RLS to
 * this tenant's rows.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {string} tenantId
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTenant(pool, tenantId, fn) {
  if (typeof tenantId !== 'string' || !UUID_PATTERN.test(tenantId)) {
    throw new TypeError('tenantId must be a UUID');
  }
  return inTransaction(pool, [['app.tenant_id', tenantId]], fn);
}

/**
 * Runs fn with the lookup setting for one tenant slug, so the tenant row and
 * its graveyards become readable. Used by bootstrap tooling and public lookups.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {string} slug
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTenantSlug(pool, slug, fn) {
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new TypeError('tenant slug must be a non-empty string');
  }
  return inTransaction(pool, [['app.lookup_slug', slug]], fn);
}
