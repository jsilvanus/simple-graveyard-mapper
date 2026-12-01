import pg from 'pg';

/**
 * @param {ReturnType<typeof import('../config.js').loadConfig>} config
 * @param {import('pg').PoolConfig} [overrides]
 * @returns {import('pg').Pool}
 */
export function createPool(config, overrides = {}) {
  const { url, host, port, user, password, name } = config.database;
  const target = url ? { connectionString: url } : { host, port, user, password, database: name };
  return new pg.Pool({ max: 10, idleTimeoutMillis: 30_000, ...target, ...overrides });
}
