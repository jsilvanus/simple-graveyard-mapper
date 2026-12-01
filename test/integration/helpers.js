import pg from 'pg';
import { runMigrations } from '../../src/server/db/migrate.js';

/**
 * Role that the app-facing pool switches to. It is not a superuser and not the
 * table owner, so row-level security applies to it, as it does in production.
 */
export const APP_ROLE = 'sigma_rls_test';

/** @returns {string} */
export function databaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL must be set to run integration tests (see README)');
  return url;
}

/** Pool as the database owner (used for migrations and fixtures). */
export function ownerPool() {
  return new pg.Pool({ connectionString: databaseUrl(), max: 4 });
}

/**
 * Pool whose every connection runs as APP_ROLE. The role is a startup
 * parameter of the connection (`-c role=...`), so it is in force before the
 * first query is sent and there is no window in which a query runs as the
 * owner. Call `prepareDatabase` first: the role must exist when the first
 * connection opens.
 * @returns {pg.Pool}
 */
export function appPool() {
  return new pg.Pool({
    connectionString: databaseUrl(),
    max: 4,
    options: `-c role=${APP_ROLE}`,
  });
}

/**
 * Applies migrations, then makes sure APP_ROLE exists, is granted to the
 * connecting user and has table privileges. Creating the role needs CREATEROLE
 * (or superuser); see README, "Integration tests".
 *
 * @param {pg.Pool} owner
 */
export async function prepareDatabase(owner) {
  await runMigrations(owner);

  const role = await owner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  if (role.rowCount === 0) {
    await owner.query(`CREATE ROLE ${APP_ROLE} NOLOGIN`);
  }

  const membership = await owner.query("SELECT pg_has_role(current_user, $1, 'MEMBER') AS member", [
    APP_ROLE,
  ]);
  if (!membership.rows[0].member) {
    await owner.query(`GRANT ${APP_ROLE} TO CURRENT_USER`);
  }

  await owner.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
  await owner.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
  );
}
