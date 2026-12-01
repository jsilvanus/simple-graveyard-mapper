import { withTenantSlug } from '../db/withTenant.js';

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class TenancyError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string }} [options]
   */
  constructor(message, { code = 'invalid' } = {}) {
    super(message);
    this.name = 'TenancyError';
    this.code = code;
  }
}

/** @param {unknown} slug @param {string} label */
export function validateSlug(slug, label = 'slug') {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
    throw new TenancyError(
      `${label} must be 1-63 lowercase letters, digits or hyphens, not starting or ending with a hyphen`,
    );
  }
}

/** @param {unknown} name @returns {string} the trimmed name */
export function validateName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed.length === 0 || trimmed.length > 200) {
    throw new TenancyError('name must be 1-200 characters');
  }
  return trimmed;
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ slug: string, name: string }} input
 * @returns {Promise<{ id: string, slug: string, name: string }>}
 */
export async function createTenant(pool, { slug, name }) {
  validateSlug(slug);
  const cleanName = validateName(name);
  return withTenantSlug(pool, slug, async (client) => {
    const { rows } = await client.query(
      'INSERT INTO tenants (slug, name) VALUES ($1, $2) RETURNING id, slug, name',
      [slug, cleanName],
    );
    return rows[0];
  });
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ tenantSlug: string, slug: string, name: string, sort?: number }} input
 * @returns {Promise<{ id: string, tenant_id: string, slug: string, name: string, sort: number }>}
 */
export async function createGraveyard(pool, { tenantSlug, slug, name, sort = 0 }) {
  validateSlug(tenantSlug, 'tenant slug');
  validateSlug(slug, 'graveyard slug');
  const cleanName = validateName(name);
  if (!Number.isSafeInteger(sort)) throw new TenancyError('sort must be a whole number');

  return withTenantSlug(pool, tenantSlug, async (client) => {
    const tenant = await client.query('SELECT id FROM tenants WHERE slug = $1', [tenantSlug]);
    if (tenant.rowCount === 0) {
      throw new TenancyError(`Tenant not found: ${tenantSlug}`, { code: 'not_found' });
    }
    const tenantId = tenant.rows[0].id;
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const { rows } = await client.query(
      `INSERT INTO graveyards (tenant_id, slug, name, sort)
       VALUES ($1, $2, $3, $4)
       RETURNING id, tenant_id, slug, name, sort`,
      [tenantId, slug, cleanName, sort],
    );
    return rows[0];
  });
}
