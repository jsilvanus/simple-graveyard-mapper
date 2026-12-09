import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildApp } from '../../../src/server/app.js';
import {
  gateVersion,
  hashGatePassword,
  sealGateToken,
  verifyGatePassword,
  verifyGateToken,
} from '../../../src/server/auth/gate.js';
import { loadConfig } from '../../../src/server/config.js';
import { createLogger } from '../../../src/server/logger.js';
import { createMetrics } from '../../../src/server/services/metrics.js';

const logger = createLogger('silent');

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://unused@localhost/unused',
  AUTH_MODE: 'dev',
  SESSION_SECRET: 'test-secret-that-is-at-least-32-characters-long',
};

function createDistDir() {
  const distDir = mkdtempSync(join(tmpdir(), 'sigma-gate-dist-'));
  mkdirSync(join(distDir, 'admin'));
  mkdirSync(join(distDir, 'home'));
  mkdirSync(join(distDir, 'embed'));
  mkdirSync(join(distDir, '.vite'));
  writeFileSync(join(distDir, 'admin', 'index.html'), '<!doctype html><title>admin</title>');
  writeFileSync(
    join(distDir, 'home', 'index.html'),
    '<!doctype html><head></head><title>home</title>',
  );
  writeFileSync(join(distDir, 'embed', 'sigma-embed.js'), 'console.log("embed");');
  writeFileSync(
    join(distDir, '.vite', 'manifest.json'),
    JSON.stringify({
      'public/main.js': { file: 'assets/public.js', css: [] },
    }),
  );
  return distDir;
}

function createGateMockPool({ passwordHash = null, allowEmbed = true } = {}) {
  const tenantId = '00000000-0000-4000-8000-000000000001';
  const graveyardId = '00000000-0000-4000-8000-000000000002';
  const query = async (sql) => {
    if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
    if (sql.includes('resolve_graveyard')) {
      return {
        rows: [
          {
            tenant_id: tenantId,
            graveyard_id: graveyardId,
            tenant_slug: 'parish',
            graveyard_slug: 'old',
            graveyard_name: 'Old Graveyard',
          },
        ],
      };
    }
    if (sql.includes('tenant_public_gate')) {
      return {
        rows: [
          {
            tenant_id: tenantId,
            tenant_slug: 'parish',
            tenant_name: 'Parish',
            public_gate_password_hash: passwordHash,
            public_gate_allow_embed: allowEmbed,
          },
        ],
      };
    }
    if (sql.includes('tenant_rights')) {
      return { rows: [] };
    }
    if (sql.includes('FROM map_versions')) {
      return {
        rows: [
          {
            version_no: 1,
            created_at: new Date('2026-01-01T00:00:00Z'),
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
          },
        ],
      };
    }
    return { rows: [] };
  };
  return {
    query,
    connect: async () => ({ query, release: () => {} }),
  };
}

function startApp(env, pool) {
  const distDir = createDistDir();
  return new Promise((resolve) => {
    const server = buildApp({
      config: loadConfig({ ...BASE_ENV, ...env }),
      pool,
      logger,
      metrics: createMetrics(),
      distDir,
    }).listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        base: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(done);
            rmSync(distDir, { recursive: true, force: true });
          }),
      });
    });
  });
}

describe('gate crypto & tokens', () => {
  it('hashes and verifies tenant gate passwords with scrypt', () => {
    const hash = hashGatePassword('secret-123');
    assert.ok(hash.startsWith('scrypt:'));
    assert.equal(verifyGatePassword('secret-123', hash), true);
    assert.equal(verifyGatePassword('wrong', hash), false);
    assert.equal(verifyGatePassword('secret-123', 'invalid'), false);
  });

  it('seals and verifies gate tokens and rejects expired or rotated versions', () => {
    const secret = BASE_ENV.SESSION_SECRET;
    const v1 = gateVersion('hash-1');
    const v2 = gateVersion('hash-2');
    const now = 1_700_000_000_000;
    const token = sealGateToken(secret, 'tenant-gate:parish', v1, now);
    assert.equal(verifyGateToken(secret, 'tenant-gate:parish', v1, token, now + 1000), true);
    assert.equal(verifyGateToken(secret, 'tenant-gate:parish', v2, token, now + 1000), false);
    assert.equal(
      verifyGateToken(secret, 'tenant-gate:parish', v1, token, now + 25 * 60 * 60 * 1000),
      false,
    );
  });
});

describe('app-level gate (GATE_PASSWORD)', () => {
  let app;
  before(async () => {
    app = await startApp({ GATE_PASSWORD: 'work-in-progress-pass' }, createGateMockPool());
  });
  after(async () => app.close());

  it('allows /healthz but blocks public, embed, and staff login until unlocked', async () => {
    const health = await fetch(`${app.base}/healthz`);
    assert.equal(health.status, 200);

    const home = await fetch(`${app.base}/`, { headers: { Accept: 'text/html' } });
    assert.equal(home.status, 401);
    assert.match(await home.text(), /name="password"/);

    const admin = await fetch(`${app.base}/admin/`, { headers: { Accept: 'text/html' } });
    assert.equal(admin.status, 401);
    assert.match(await admin.text(), /action="\/gate"/);

    const api = await fetch(`${app.base}/api/public/catalog`);
    assert.equal(api.status, 401);

    const embed = await fetch(`${app.base}/embed.js`);
    assert.equal(embed.status, 401);
  });

  it('rejects wrong password and unlocks on correct password, while still requiring staff login for /admin/', async () => {
    const bad = await fetch(`${app.base}/gate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'http://localhost:3000',
        Accept: 'application/json',
      },
      body: 'password=nope',
    });
    assert.equal(bad.status, 401);

    const ok = await fetch(`${app.base}/gate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'http://localhost:3000',
      },
      body: 'password=work-in-progress-pass&next=%2Fadmin%2F',
      redirect: 'manual',
    });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), '/admin/');
    const cookie = ok.headers.get('set-cookie').split(';')[0];

    const home = await fetch(`${app.base}/`, { headers: { Cookie: cookie } });
    assert.equal(home.status, 200);

    // /admin/ still requires staff login after passing the app gate!
    const admin = await fetch(`${app.base}/admin/`, { headers: { Cookie: cookie } });
    assert.equal(admin.status, 401);
    assert.match(await admin.text(), /Dev sign in/);
  });
});

describe('tenant public gate', () => {
  const passwordHash = hashGatePassword('parish-secret');

  describe('password-protected with embeds allowed', () => {
    let app;
    before(async () => {
      app = await startApp(
        { CORS_ORIGINS: 'https://embed.example' },
        createGateMockPool({ passwordHash, allowEmbed: true }),
      );
    });
    after(async () => app.close());

    it('gates /m/:tenant/:graveyard and unlocks via form POST', async () => {
      const locked = await fetch(`${app.base}/m/parish/old`);
      assert.equal(locked.status, 401);
      assert.match(locked.headers.get('content-security-policy'), /frame-ancestors \*/);
      assert.match(await locked.text(), /action="\/gate\/t\/parish"/);

      const unlock = await fetch(`${app.base}/gate/t/parish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'http://localhost:3000',
        },
        body: 'password=parish-secret&next=%2Fm%2Fparish%2Fold',
        redirect: 'manual',
      });
      assert.equal(unlock.status, 302);
      const cookie = unlock.headers.get('set-cookie').split(';')[0];

      const unlocked = await fetch(`${app.base}/m/parish/old`, { headers: { Cookie: cookie } });
      assert.equal(unlocked.status, 200);
      assert.equal(unlocked.headers.get('cache-control'), 'private, no-store');
    });

    it('gates /api/public/:tenant/:graveyard/meta and unlocks via POST /api/public/:tenant/gate token', async () => {
      const locked = await fetch(`${app.base}/api/public/parish/old/meta`, {
        headers: { Origin: 'https://embed.example' },
      });
      assert.equal(locked.status, 401);
      const body = await locked.json();
      assert.equal(body.gateRequired, true);

      const bad = await fetch(`${app.base}/api/public/parish/gate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://embed.example' },
        body: JSON.stringify({ password: 'wrong' }),
      });
      assert.equal(bad.status, 401);

      const unlock = await fetch(`${app.base}/api/public/parish/gate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://embed.example' },
        body: JSON.stringify({ password: 'parish-secret' }),
      });
      assert.equal(unlock.status, 200);
      assert.equal(unlock.headers.get('access-control-allow-origin'), 'https://embed.example');
      const { token } = await unlock.json();
      assert.ok(token);

      const meta = await fetch(`${app.base}/api/public/parish/old/meta`, {
        headers: { Origin: 'https://embed.example', 'X-Sigma-Gate-Token': token },
      });
      assert.equal(meta.status, 200);
      assert.equal(meta.headers.get('cache-control'), 'private, no-store');
    });
  });

  describe('embeds disabled', () => {
    let app;
    before(async () => {
      app = await startApp(
        { CORS_ORIGINS: 'https://embed.example' },
        createGateMockPool({ passwordHash: null, allowEmbed: false }),
      );
    });
    after(async () => app.close());

    it('sets frame-ancestors none on public page and rejects cross-origin API calls with 403', async () => {
      const page = await fetch(`${app.base}/m/parish/old`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);

      const crossOriginMeta = await fetch(`${app.base}/api/public/parish/old/meta`, {
        headers: { Origin: 'https://embed.example' },
      });
      assert.equal(crossOriginMeta.status, 403);
      const body = await crossOriginMeta.json();
      assert.equal(body.embedDisabled, true);

      const sameOriginMeta = await fetch(`${app.base}/api/public/parish/old/meta`);
      assert.equal(sameOriginMeta.status, 200);
    });
  });
});
