import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../../src/server/config.js';

const DEV_ENV = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgres://sigma:secret@localhost:5432/sigma_dev',
};

const PROD_ENV = {
  NODE_ENV: 'production',
  BASE_URL: 'https://sigma.example.org',
  DATABASE_URL: 'postgres://sigma:secret@db.internal:5432/sigma',
  SESSION_SECRET: 'x'.repeat(40),
  AUTH_MODE: 'oidc',
  OIDC_ISSUER: 'https://sso.example.org/realms/parish',
  OIDC_CLIENT_ID: 'sigma',
  OIDC_CLIENT_SECRET: 'client-secret',
};

/** @param {() => unknown} fn @returns {string[]} problems reported by the ConfigError */
function problemsOf(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ConfigError, `expected ConfigError, got ${err}`);
    return err.problems;
  }
  assert.fail('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('applies development defaults', () => {
    const config = loadConfig(DEV_ENV);
    assert.equal(config.isProduction, false);
    assert.equal(config.port, 3000);
    assert.equal(config.logLevel, 'info');
    assert.equal(config.auth.mode, 'dev');
    assert.equal(config.storage.driver, 'local');
    assert.equal(config.contactRetentionDays, 30);
    assert.deepEqual([...config.corsOrigins], []);
    assert.equal(config.database.name, 'sigma');
  });

  it('accepts a complete production configuration', () => {
    const config = loadConfig(PROD_ENV);
    assert.equal(config.isProduction, true);
    assert.equal(config.baseUrl, 'https://sigma.example.org');
    assert.equal(config.auth.mode, 'oidc');
    assert.equal(config.auth.oidc.groupPrefix, 'parish/');
    assert.equal(config.auth.oidc.groupsClaim, 'groups');
  });

  it('is frozen so nothing can change it at run time', () => {
    const config = loadConfig(DEV_ENV);
    assert.ok(Object.isFrozen(config));
    assert.ok(Object.isFrozen(config.database));
  });

  it('defaults the unused tileset cleanup to list and rejects unknown modes', () => {
    assert.equal(loadConfig(DEV_ENV).unusedTilesetCleanup, 'list');
    assert.equal(
      loadConfig({ ...DEV_ENV, UNUSED_TILESET_CLEANUP: 'Remove' }).unusedTilesetCleanup,
      'remove',
    );
    const problems = problemsOf(() => loadConfig({ ...DEV_ENV, UNUSED_TILESET_CLEANUP: 'delete' }));
    assert.ok(problems.some((p) => p.includes('UNUSED_TILESET_CLEANUP')));
  });

  it('requires a database connection', () => {
    const problems = problemsOf(() => loadConfig({ NODE_ENV: 'development' }));
    assert.ok(problems.some((p) => p.includes('DATABASE_URL')));
  });

  it('accepts DB_USER and DB_PASSWORD instead of DATABASE_URL', () => {
    const config = loadConfig({ DB_USER: 'sigma', DB_PASSWORD: 'secret', DB_HOST: 'db' });
    assert.equal(config.database.user, 'sigma');
    assert.equal(config.database.host, 'db');
  });

  it('fails fast in production when required values are missing', () => {
    const problems = problemsOf(() =>
      loadConfig({ ...PROD_ENV, BASE_URL: undefined, SESSION_SECRET: undefined }),
    );
    assert.ok(problems.some((p) => p.includes('BASE_URL is required')));
    assert.ok(problems.some((p) => p.includes('SESSION_SECRET is required')));
  });

  it('rejects a short production session secret', () => {
    const problems = problemsOf(() => loadConfig({ ...PROD_ENV, SESSION_SECRET: 'short' }));
    assert.ok(problems.some((p) => p.includes('at least 32 characters')));
  });

  it('refuses AUTH_MODE=dev in production and requires AUTH_MODE there', () => {
    const dev = problemsOf(() => loadConfig({ ...PROD_ENV, AUTH_MODE: 'dev' }));
    assert.ok(dev.some((p) => p.includes('refused in production')));
    const missing = problemsOf(() => loadConfig({ ...PROD_ENV, AUTH_MODE: undefined }));
    assert.ok(missing.some((p) => p.includes('AUTH_MODE is required in production')));
  });

  it('rejects an unknown AUTH_MODE', () => {
    const problems = problemsOf(() => loadConfig({ ...DEV_ENV, AUTH_MODE: 'magic' }));
    assert.ok(problems.some((p) => p.startsWith('AUTH_MODE must be one of')));
  });

  it('requires ADMIN_PASSWORD for local auth, at least 12 characters in production', () => {
    const missing = problemsOf(() => loadConfig({ ...DEV_ENV, AUTH_MODE: 'local' }));
    assert.ok(missing.some((p) => p.includes('ADMIN_PASSWORD is required')));
    const short = problemsOf(() =>
      loadConfig({
        ...PROD_ENV,
        AUTH_MODE: 'both',
        ADMIN_PASSWORD: 'short',
        OIDC_ISSUER: 'https://x.example.org',
      }),
    );
    assert.ok(short.some((p) => p.includes('at least 12 characters')));
  });

  it('requires the OIDC settings when OIDC is enabled', () => {
    const problems = problemsOf(() => loadConfig({ ...DEV_ENV, AUTH_MODE: 'oidc' }));
    assert.ok(problems.some((p) => p.includes('OIDC_ISSUER is required')));
    assert.ok(problems.some((p) => p.includes('OIDC_CLIENT_SECRET is required')));
  });

  it('requires bucket and region for the s3 storage driver', () => {
    const problems = problemsOf(() => loadConfig({ ...DEV_ENV, STORAGE_DRIVER: 's3' }));
    assert.ok(problems.some((p) => p.includes('S3_BUCKET')));
    assert.ok(problems.some((p) => p.includes('S3_REGION')));
  });

  it('requires the mail relay URL and token together', () => {
    const problems = problemsOf(() =>
      loadConfig({ ...DEV_ENV, MAIL_RELAY_URL: 'https://relay.example.org' }),
    );
    assert.ok(problems.some((p) => p.includes('MAIL_RELAY_URL and MAIL_RELAY_TOKEN')));
    const config = loadConfig({
      ...DEV_ENV,
      MAIL_RELAY_URL: 'https://relay.example.org/',
      MAIL_RELAY_TOKEN: 'token',
      STAFF_NOTIFY_EMAIL: 'staff@example.org',
    });
    assert.equal(config.mail.relayUrl, 'https://relay.example.org');
    assert.equal(config.mail.staffNotifyEmail, 'staff@example.org');
  });

  it('accepts only exact origins in CORS_ORIGINS', () => {
    const bad = problemsOf(() =>
      loadConfig({ ...DEV_ENV, CORS_ORIGINS: 'https://example.org/path' }),
    );
    assert.ok(bad.some((p) => p.includes('exact origin')));
    const config = loadConfig({
      ...DEV_ENV,
      CORS_ORIGINS: 'https://example.org, https://www.example.org',
    });
    assert.deepEqual([...config.corsOrigins], ['https://example.org', 'https://www.example.org']);
  });

  it('validates CONTACT_RETENTION_DAYS as a whole number', () => {
    assert.equal(loadConfig({ ...DEV_ENV, CONTACT_RETENTION_DAYS: '7' }).contactRetentionDays, 7);
    const problems = problemsOf(() => loadConfig({ ...DEV_ENV, CONTACT_RETENTION_DAYS: 'soon' }));
    assert.ok(problems.some((p) => p.includes('CONTACT_RETENTION_DAYS')));
  });

  it('reports every problem at once', () => {
    const problems = problemsOf(() => loadConfig({ NODE_ENV: 'production' }));
    assert.ok(problems.length >= 4, `expected several problems, got ${problems.length}`);
  });
});
