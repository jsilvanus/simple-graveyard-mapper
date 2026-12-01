import pg from 'pg';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createGraveyard, createTenant } from '../../src/server/services/tenancy.js';
import { DATABASE_URL } from './env.js';

/** @type {pg.Pool | null} */
let pool = null;

/** Owner connection for seeding (migrations, fixtures). Not the RLS-enforced role. */
export function ownerPool() {
  pool ??= new pg.Pool({ connectionString: DATABASE_URL, max: 2 });
  return pool;
}

/** Empties every application table and applies migrations first. */
export async function resetDatabase() {
  const db = ownerPool();
  await runMigrations(db);
  const { rows } = await db.query(
    `SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
  );
  if (rows.length > 0) {
    const names = rows.map((row) => `"${row.tablename}"`).join(', ');
    await db.query(`TRUNCATE ${names} RESTART IDENTITY CASCADE`);
  }
}

/**
 * @param {{ slug?: string, name?: string }} [options]
 * @returns {Promise<{ id: string, slug: string, name: string }>}
 */
export function seedTenant({ slug = 'example', name = 'Example parish' } = {}) {
  return createTenant(ownerPool(), { slug, name });
}

/**
 * @param {{ tenant?: string, slug?: string, name?: string }} [options]
 */
export function seedGraveyard({ tenant = 'example', slug = 'main', name = 'Test graveyard' } = {}) {
  return createGraveyard(ownerPool(), { tenantSlug: tenant, slug, name });
}

/** Closes the seeding pool. Call from afterAll in specs that use it. */
export async function closeOwnerPool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
