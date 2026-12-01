import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../../../src/server/config.js';

const PROD = {
  NODE_ENV: 'production',
  BASE_URL: 'https://sigma.example.org',
  DATABASE_URL: 'postgres://sigma:secret@db.internal:5432/sigma',
  SESSION_SECRET: 'x'.repeat(40),
  AUTH_MODE: 'oidc',
  OIDC_CLIENT_ID: 'sigma',
  OIDC_CLIENT_SECRET: 'client-secret',
};

function problemsOf(env) {
  try {
    loadConfig(env);
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return err.problems;
  }
  return [];
}

describe('auth configuration', () => {
  it('refuses an http OIDC issuer in production', () => {
    const problems = problemsOf({ ...PROD, OIDC_ISSUER: 'http://sso.internal/realms/x' });
    assert.ok(problems.some((p) => p.includes('OIDC_ISSUER must be an https URL')));
  });

  it('accepts an https OIDC issuer in production', () => {
    assert.deepEqual(problemsOf({ ...PROD, OIDC_ISSUER: 'https://sso.example.org/realms/x' }), []);
  });

  it('allows an http OIDC issuer outside production', () => {
    const config = loadConfig({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgres://sigma:secret@localhost:5432/sigma_dev',
      AUTH_MODE: 'oidc',
      OIDC_ISSUER: 'http://127.0.0.1:9999',
      OIDC_CLIENT_ID: 'sigma',
      OIDC_CLIENT_SECRET: 'client-secret',
    });
    assert.equal(config.auth.oidc.issuer, 'http://127.0.0.1:9999');
  });

  it('refuses a malformed OIDC issuer', () => {
    const problems = problemsOf({ ...PROD, OIDC_ISSUER: 'not a url' });
    assert.ok(problems.some((p) => p.includes('OIDC_ISSUER')));
  });
});
