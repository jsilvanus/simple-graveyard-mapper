import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { buildApp } from '../../src/server/app.js';
import { createSession, sealValue, SESSION_COOKIE } from '../../src/server/auth/session.js';
import { loadConfig } from '../../src/server/config.js';
import { createLogger } from '../../src/server/logger.js';
import { createTenant, createGraveyard } from '../../src/server/services/tenancy.js';
import { createMetrics } from '../../src/server/services/metrics.js';
import { appPool, databaseUrl } from './helpers.js';

export const TEST_SESSION_SECRET = 'integration-session-secret-0123456789abcdef';

/** @returns {Promise<number>} a port that was free a moment ago */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Starts the real Express app on a free port, connected as the RLS-enforced app role.
 *
 * @param {{ env?: Record<string, string>, aiReader?: object, logger?: import('pino').Logger }} [options]
 */
export async function startApp({ env = {}, aiReader, logger } = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // Each app instance gets its own asset directory, removed on close().
  const storageDir = await mkdtemp(path.join(tmpdir(), 'sigma-it-assets-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl(),
    BASE_URL: base,
    SESSION_SECRET: TEST_SESSION_SECRET,
    AUTH_MODE: 'dev',
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_DIR: storageDir,
    ...env,
  });
  const pool = appPool();
  const app = buildApp({
    config,
    pool,
    logger: logger ?? createLogger(process.env.SIGMA_TEST_LOG ?? 'silent'),
    metrics: createMetrics(),
    aiReader,
  });
  const server = await new Promise((resolve) => {
    const listening = app.listen(port, '127.0.0.1', () => resolve(listening));
  });
  return {
    base,
    config,
    pool,
    storageDir,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
      await rm(storageDir, { recursive: true, force: true });
    },
  };
}

/** @returns {string} a short random suffix for slugs, unique per test run */
export function suffix() {
  return randomUUID().slice(0, 8);
}

/**
 * Creates a tenant with graveyards through the tenancy service.
 *
 * @param {import('pg').Pool} pool
 * @param {string} slug
 * @param {string[]} graveyardSlugs
 */
export async function makeTenant(pool, slug, graveyardSlugs = ['north']) {
  const tenant = await createTenant(pool, { slug, name: `Tenant ${slug}` });
  const graveyards = [];
  for (const [index, graveyardSlug] of graveyardSlugs.entries()) {
    graveyards.push(
      await createGraveyard(pool, {
        tenantSlug: slug,
        slug: graveyardSlug,
        name: `${graveyardSlug} of ${slug}`,
        sort: index,
      }),
    );
  }
  return { tenant, graveyards };
}

/**
 * Signs a user in directly through the session table and returns a Cookie header.
 *
 * @param {ReturnType<typeof loadConfig>} config
 * @param {import('pg').Pool} pool
 * @param {{ sub: string, name?: string, groupRights?: Record<string, string[]>, platformAdmin?: boolean }} user
 * @returns {Promise<string>}
 */
export async function cookieFor(config, pool, user) {
  const session = await createSession(pool, {
    userSub: user.sub,
    userName: user.name ?? user.sub,
    authMethod: 'oidc',
    platformAdmin: user.platformAdmin ?? false,
    groupRights: user.groupRights ?? {},
  });
  return `${SESSION_COOKIE}=${sealValue(config.sessionSecret, 'session', session.id)}`;
}
