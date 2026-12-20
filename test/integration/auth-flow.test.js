import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startStubIssuer } from '../fixtures/auth/stub-issuer.js';
import { prepareDatabase, ownerPool } from './helpers.js';
import { findTenantBySlug } from '../../src/server/auth/db.js';
import { makeTenant, startApp, suffix } from './auth-harness.js';

/** @param {string | null} header @returns {string} the name=value pair of a Set-Cookie header */
function pair(header) {
  return header.split(';')[0];
}

function cookieFrom(res, name) {
  const raw = res.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
  return raw ? pair(raw) : null;
}

describe('OIDC sign-in against a stub issuer', () => {
  const s = suffix();
  const slug = `oidc-${s}`;
  const clientId = 'sigma-test';
  const clientSecret = 'stub-client-secret';
  /** @type {Awaited<ReturnType<typeof startStubIssuer>>} */
  let issuer;
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    issuer = await startStubIssuer({
      clientId,
      clientSecret,
      sub: `stub-${s}`,
      name: 'Stub Person',
      picture: 'https://accounts.example/avatar/stub-person.jpg',
      groups: [`parish/${slug}/sigma-map`],
    });
    app = await startApp({
      env: {
        AUTH_MODE: 'oidc',
        OIDC_ISSUER: issuer.issuer,
        OIDC_CLIENT_ID: clientId,
        OIDC_CLIENT_SECRET: clientSecret,
      },
    });
    await makeTenant(app.pool, slug, ['north']);
  });

  after(async () => {
    await app?.close();
    await issuer?.close();
    await owner?.end();
  });

  /** Runs login and callback, returning the session cookie and the final callback response. */
  async function signIn() {
    const login = await fetch(`${app.base}/auth/login`, { redirect: 'manual' });
    assert.equal(login.status, 302);
    const oidcCookie = cookieFrom(login, 'sigma_oidc');
    assert.ok(oidcCookie, 'login sets the transaction cookie');

    const authorize = await fetch(login.headers.get('location'), { redirect: 'manual' });
    assert.equal(authorize.status, 302);
    const callback = await fetch(authorize.headers.get('location'), {
      redirect: 'manual',
      headers: { cookie: oidcCookie },
    });
    return { callback, oidcCookie, location: authorize.headers.get('location') };
  }

  it('redirects to the issuer with PKCE, state and nonce', async () => {
    const login = await fetch(`${app.base}/auth/login`, { redirect: 'manual' });
    const target = new URL(login.headers.get('location'));
    assert.equal(target.origin, issuer.issuer);
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(target.searchParams.get('code_challenge'));
    assert.ok(target.searchParams.get('state'));
    assert.ok(target.searchParams.get('nonce'));
    assert.equal(target.searchParams.get('scope'), 'openid profile email');
    assert.equal(target.searchParams.get('redirect_uri'), `${app.base}/auth/callback`);
  });

  it('completes sign-in when the UserInfo endpoint rejects the access token', async () => {
    issuer.setPicture(undefined);
    issuer.setUserinfoFailure(true);
    try {
      const { callback } = await signIn();
      assert.equal(callback.status, 302);
      assert.equal(callback.headers.get('location'), `${app.base}/admin/`);
    } finally {
      issuer.setPicture('https://accounts.example/avatar/stub-person.jpg');
      issuer.setUserinfoFailure(false);
    }
  });

  it('completes the callback, creates a session and redirects to admin', async () => {
    const { callback } = await signIn();
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), `${app.base}/admin/`);
    const sessionCookie = cookieFrom(callback, 'sigma_sid');
    assert.ok(sessionCookie, 'callback sets the session cookie');
    assert.match(callback.headers.getSetCookie().join(' '), /HttpOnly/);
    assert.match(callback.headers.getSetCookie().join(' '), /SameSite=Lax/);
  });

  it('the session reports the user and rights from groups', async () => {
    const { callback } = await signIn();
    const sessionCookie = cookieFrom(callback, 'sigma_sid');
    const me = await fetch(`${app.base}/api/admin/me`, { headers: { cookie: sessionCookie } });
    assert.equal(me.status, 200);
    const body = await me.json();
    assert.equal(body.user.name, 'Stub Person');
    assert.equal(body.user.pictureUrl, 'https://accounts.example/avatar/stub-person.jpg');
    assert.equal(body.platformAdmin, false);
    const tenant = body.tenants.find((t) => t.slug === slug);
    assert.ok(tenant, 'the group tenant is listed');
    assert.deepEqual(tenant.rights, ['map']);
    assert.equal(tenant.graveyards[0].slug, 'north');
    assert.deepEqual(tenant.graveyards[0].rights, ['map']);
  });

  it('refuses a callback whose state does not match the transaction', async () => {
    const login = await fetch(`${app.base}/auth/login`, { redirect: 'manual' });
    const oidcCookie = cookieFrom(login, 'sigma_oidc');
    const authorize = await fetch(login.headers.get('location'), { redirect: 'manual' });
    const back = new URL(authorize.headers.get('location'));
    back.searchParams.set('state', 'forged-state');
    const res = await fetch(back, { redirect: 'manual', headers: { cookie: oidcCookie } });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.error, 'Sign-in failed');
    assert.equal(typeof body.request_id, 'string');
  });

  it('refuses a callback without the transaction cookie', async () => {
    const { location } = await signIn();
    const res = await fetch(location, { redirect: 'manual' });
    assert.equal(res.status, 400);
  });

  it('a request without a session gets 401 from the admin API', async () => {
    const res = await fetch(`${app.base}/api/admin/me`);
    assert.equal(res.status, 401);
  });

  it('logout destroys the session and redirects to the issuer end-session endpoint', async () => {
    const { callback } = await signIn();
    const sessionCookie = cookieFrom(callback, 'sigma_sid');
    const out = await fetch(`${app.base}/auth/logout`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: sessionCookie, origin: app.base },
    });
    assert.equal(out.status, 303);
    assert.equal(new URL(out.headers.get('location')).origin, issuer.issuer);
    assert.match(out.headers.get('location'), /id_token_hint=/);

    const after = await fetch(`${app.base}/api/admin/me`, { headers: { cookie: sessionCookie } });
    assert.equal(after.status, 401);
  });

  it('a POST to /auth/logout from another origin is refused', async () => {
    const { callback } = await signIn();
    const sessionCookie = cookieFrom(callback, 'sigma_sid');
    const res = await fetch(`${app.base}/auth/logout`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: sessionCookie, origin: 'https://evil.example' },
    });
    assert.equal(res.status, 403);
    const still = await fetch(`${app.base}/api/admin/me`, { headers: { cookie: sessionCookie } });
    assert.equal(still.status, 200);
  });

  it('local login is not mounted in oidc mode', async () => {
    const res = await fetch(`${app.base}/auth/local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base },
      body: JSON.stringify({ password: 'anything' }),
    });
    assert.equal(res.status, 404);
  });
});

describe('break-glass local login', () => {
  const PASSWORD = 'break-glass-password-123';
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { AUTH_MODE: 'local', ADMIN_PASSWORD: PASSWORD } });
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  function login(password, headers = {}) {
    return fetch(`${app.base}/auth/local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: app.base, ...headers },
      body: JSON.stringify({ password }),
    });
  }

  it('signs in with the admin password as platform admin', async () => {
    const res = await login(PASSWORD);
    assert.equal(res.status, 200);
    const sessionCookie = cookieFrom(res, 'sigma_sid');
    assert.ok(sessionCookie);
    const me = await fetch(`${app.base}/api/admin/me`, { headers: { cookie: sessionCookie } });
    const body = await me.json();
    assert.equal(body.platformAdmin, true);
    assert.equal(body.user.authMethod, 'local');
  });

  it('refuses a wrong password, locks after five failures, and reports Retry-After', async () => {
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await login('wrong-password')).status, 401);
    }
    const fifth = await login('wrong-password');
    assert.equal(fifth.status, 401);
    const locked = await login(PASSWORD);
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
  });

  it('refuses a local login from another origin', async () => {
    const res = await login(PASSWORD, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
  });
});

describe('dev sign-in', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { AUTH_MODE: 'dev' } });
    // The fixture users use the tenant slug "example"; create it once.
    // Tenant rows are row-level secured, so look up through the app role.
    const existing = await findTenantBySlug(app.pool, 'example');
    if (!existing) await makeTenant(app.pool, 'example', ['north']);
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  it('signs in a fixture user and reports the fixture rights', async () => {
    const res = await fetch(`${app.base}/auth/dev?user=dev-admin`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    const sessionCookie = cookieFrom(res, 'sigma_sid');
    const me = await fetch(`${app.base}/api/admin/me`, { headers: { cookie: sessionCookie } });
    const body = await me.json();
    const tenant = body.tenants.find((t) => t.slug === 'example');
    assert.deepEqual(tenant.rights, ['view', 'map', 'import', 'graves', 'requests', 'admin']);
  });

  it('a fixture platform admin is a platform admin', async () => {
    const res = await fetch(`${app.base}/auth/dev?user=dev-platform`, { redirect: 'manual' });
    const me = await fetch(`${app.base}/api/admin/me`, {
      headers: { cookie: cookieFrom(res, 'sigma_sid') },
    });
    assert.equal((await me.json()).platformAdmin, true);
  });

  it('an unknown fixture user is refused', async () => {
    const res = await fetch(`${app.base}/auth/dev?user=nobody`, { redirect: 'manual' });
    assert.equal(res.status, 404);
  });

  it('OIDC routes are not mounted in dev mode', async () => {
    const res = await fetch(`${app.base}/auth/login`, { redirect: 'manual' });
    assert.equal(res.status, 404);
  });
});
