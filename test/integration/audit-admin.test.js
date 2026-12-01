import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

/** Counts audit events of one action for one tenant (read as that tenant). */
async function auditCount(pool, tenantId, action) {
  const { rows } = await withTenant(pool, tenantId, (client) =>
    client.query('SELECT count(*)::int AS n FROM audit_events WHERE action = $1', [action]),
  );
  return rows[0].n;
}

describe('admin API: rights, tenant isolation and audit', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const a = `aud-a-${s}`;
  const b = `aud-b-${s}`;
  let tenantA;
  /** @type {Record<string, string>} */
  const cookies = {};

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { AUTH_MODE: 'dev' } });
    tenantA = await makeTenant(app.pool, a, ['north', 'other']);
    await makeTenant(app.pool, b, ['north']);

    const users = {
      viewerA: { sub: `viewer-a-${s}`, groupRights: { [a]: ['view'] } },
      adminA: { sub: `admin-a-${s}`, groupRights: { [a]: ['admin'] } },
      mapperB: { sub: `mapper-b-${s}`, groupRights: { [b]: ['map', 'graves'] } },
      platform: { sub: `platform-${s}`, platformAdmin: true },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
    // A grant-only user: admin on one graveyard of tenant A, nothing else.
    cookies.grantAdmin = await cookieFor(app.config, app.pool, {
      sub: `grant-admin-${s}`,
    });
    await withTenant(app.pool, tenantA.tenant.id, (client) =>
      client.query(
        `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
         VALUES ($1, $2, $3, ARRAY['admin'])`,
        [tenantA.tenant.id, tenantA.graveyards[0].id, `grant-admin-${s}`],
      ),
    );
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  function call(method, path, cookie, { body, origin = app.base } = {}) {
    const headers = { cookie };
    if (origin) headers.origin = origin;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${app.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  describe('a user with rights only in tenant A', () => {
    it('can read tenant A graveyards', async () => {
      const res = await call('GET', `/api/admin/t/${a}/graveyards`, cookies.viewerA);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).graveyards.length, 2);
    });

    it('cannot read tenant B graveyards (403)', async () => {
      const res = await call('GET', `/api/admin/t/${b}/graveyards`, cookies.viewerA);
      assert.equal(res.status, 403);
    });

    it('cannot change tenant B in any way', async () => {
      const create = await call('POST', `/api/admin/t/${b}/graveyards`, cookies.viewerA, {
        body: { slug: 'evil', name: 'Evil' },
      });
      assert.equal(create.status, 403);
      const patch = await call('PATCH', `/api/admin/t/${b}/graveyards/north`, cookies.viewerA, {
        body: { name: 'Hijacked' },
      });
      assert.equal(patch.status, 403);
      const remove = await call('DELETE', `/api/admin/t/${b}/graveyards/north`, cookies.viewerA);
      assert.equal(remove.status, 403);
      const grants = await call('GET', `/api/admin/t/${b}/g/north/grants`, cookies.viewerA);
      assert.equal(grants.status, 403);
    });

    it('cannot write in tenant A without the admin right', async () => {
      const res = await call('POST', `/api/admin/t/${a}/graveyards`, cookies.viewerA, {
        body: { slug: 'nope', name: 'Nope' },
      });
      assert.equal(res.status, 403);
    });

    it('a user with rights only in tenant A cannot read tenant B graveyard grants (no sub-tenant leak)', async () => {
      const res = await call('GET', `/api/admin/t/${b}/g/north/grants`, cookies.viewerA);
      assert.equal(res.status, 403);
    });

    it('an unknown tenant is 404, not 403', async () => {
      const res = await call('GET', `/api/admin/t/no-such-tenant-${s}/graveyards`, cookies.viewerA);
      assert.equal(res.status, 404);
    });

    it('the me endpoint lists only tenant A', async () => {
      const res = await call('GET', '/api/admin/me', cookies.viewerA);
      const body = await res.json();
      assert.deepEqual(
        body.tenants.map((t) => t.slug),
        [a],
      );
      assert.deepEqual(body.tenants[0].rights, ['view']);
    });
  });

  describe('a mapper with rights only in tenant B', () => {
    it('cannot see tenant A through the me endpoint', async () => {
      const body = await (await call('GET', '/api/admin/me', cookies.mapperB)).json();
      assert.deepEqual(
        body.tenants.map((t) => t.slug),
        [b],
      );
      assert.deepEqual(body.tenants[0].rights, ['map', 'graves']);
    });

    it('cannot read tenant A through any admin route', async () => {
      const paths = [`/api/admin/t/${a}/graveyards`, `/api/admin/t/${a}/g/north/grants`];
      for (const path of paths) {
        const res = await call('GET', path, cookies.mapperB);
        assert.equal(res.status, 403, path);
      }
    });
  });

  describe('graveyard admin and audit', () => {
    it('admin creates a graveyard: 201, exactly one graveyard.create audit row', async () => {
      const before = await auditCount(app.pool, tenantA.tenant.id, 'graveyard.create');
      const res = await call('POST', `/api/admin/t/${a}/graveyards`, cookies.adminA, {
        body: { slug: 'east', name: 'East', sort: 5 },
      });
      assert.equal(res.status, 201);
      const after = await auditCount(app.pool, tenantA.tenant.id, 'graveyard.create');
      assert.equal(after - before, 1);
    });

    it('a duplicate graveyard slug is 409 and writes no audit row', async () => {
      const before = await auditCount(app.pool, tenantA.tenant.id, 'graveyard.create');
      const res = await call('POST', `/api/admin/t/${a}/graveyards`, cookies.adminA, {
        body: { slug: 'east', name: 'East again' },
      });
      assert.equal(res.status, 409);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'graveyard.create'), before);
    });

    it('invalid input is 400 with the reason', async () => {
      const res = await call('POST', `/api/admin/t/${a}/graveyards`, cookies.adminA, {
        body: { slug: 'Bad Slug', name: '' },
      });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /slug/);
    });

    it('update writes one graveyard.update audit row with before and after', async () => {
      const before = await auditCount(app.pool, tenantA.tenant.id, 'graveyard.update');
      const res = await call('PATCH', `/api/admin/t/${a}/graveyards/east`, cookies.adminA, {
        body: { name: 'East renamed' },
      });
      assert.equal(res.status, 200);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'graveyard.update'), before + 1);
      const { rows } = await withTenant(app.pool, tenantA.tenant.id, (client) =>
        client.query(
          "SELECT before, after FROM audit_events WHERE action = 'graveyard.update' ORDER BY at DESC LIMIT 1",
        ),
      );
      assert.equal(rows[0].before.name, 'East');
      assert.equal(rows[0].after.name, 'East renamed');
    });

    it('delete writes one graveyard.delete audit row', async () => {
      const before = await auditCount(app.pool, tenantA.tenant.id, 'graveyard.delete');
      const res = await call('DELETE', `/api/admin/t/${a}/graveyards/east`, cookies.adminA);
      assert.equal(res.status, 204);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'graveyard.delete'), before + 1);
    });

    it('a mutation without the same-origin header is refused and changes nothing', async () => {
      const before = await auditCount(app.pool, tenantA.tenant.id, 'graveyard.create');
      const res = await call('POST', `/api/admin/t/${a}/graveyards`, cookies.adminA, {
        body: { slug: 'sneaky', name: 'Sneaky' },
        origin: 'https://evil.example',
      });
      assert.equal(res.status, 403);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'graveyard.create'), before);
    });
  });

  describe('per-graveyard grants', () => {
    it('putting a grant writes one audit row; replacing it records before and after', async () => {
      const created = await call('PUT', `/api/admin/t/${a}/g/north/grants/user-x`, cookies.adminA, {
        body: { rights: ['graves'] },
      });
      assert.equal(created.status, 201);

      const before = await auditCount(app.pool, tenantA.tenant.id, 'grant.upsert');
      const replaced = await call(
        'PUT',
        `/api/admin/t/${a}/g/north/grants/user-x`,
        cookies.adminA,
        {
          body: { rights: ['map', 'graves'] },
        },
      );
      assert.equal(replaced.status, 200);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'grant.upsert'), before + 1);

      const { rows } = await withTenant(app.pool, tenantA.tenant.id, (client) =>
        client.query(
          "SELECT before, after FROM audit_events WHERE action = 'grant.upsert' ORDER BY at DESC LIMIT 1",
        ),
      );
      assert.deepEqual(rows[0].before, { rights: ['graves'] });
      assert.deepEqual(rows[0].after, { rights: ['map', 'graves'] });
    });

    it('a grant admin on one graveyard can list its grants but not another graveyard', async () => {
      const ok = await call('GET', `/api/admin/t/${a}/g/north/grants`, cookies.grantAdmin);
      assert.equal(ok.status, 200);
      const grants = (await ok.json()).grants.map((g) => g.user_sub);
      assert.ok(grants.includes('user-x'));

      const other = await call('GET', `/api/admin/t/${a}/g/other/grants`, cookies.grantAdmin);
      assert.equal(other.status, 403);
    });

    it('a grant admin has no tenant-wide admin rights', async () => {
      const res = await call('POST', `/api/admin/t/${a}/graveyards`, cookies.grantAdmin, {
        body: { slug: 'nope', name: 'Nope' },
      });
      assert.equal(res.status, 403);
    });

    it('a grant admin sees their graveyard in the me endpoint with the grant rights', async () => {
      const body = await (await call('GET', '/api/admin/me', cookies.grantAdmin)).json();
      const tenant = body.tenants.find((t) => t.slug === a);
      assert.ok(tenant, 'tenant A is listed through the grant');
      assert.deepEqual(tenant.rights, []);
      const north = tenant.graveyards.find((g) => g.slug === 'north');
      assert.equal(north.rights.length, 6);
    });

    it('deleting a grant writes one audit row; deleting it again is 404 with no row', async () => {
      const before = await auditCount(app.pool, tenantA.tenant.id, 'grant.delete');
      const removed = await call(
        'DELETE',
        `/api/admin/t/${a}/g/north/grants/user-x`,
        cookies.adminA,
      );
      assert.equal(removed.status, 204);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'grant.delete'), before + 1);

      const again = await call('DELETE', `/api/admin/t/${a}/g/north/grants/user-x`, cookies.adminA);
      assert.equal(again.status, 404);
      assert.equal(await auditCount(app.pool, tenantA.tenant.id, 'grant.delete'), before + 1);
    });
  });

  describe('platform admin', () => {
    const newSlug = `aud-new-${s}`;

    it('a tenant admin cannot create tenants', async () => {
      const res = await call('POST', '/api/admin/tenants', cookies.adminA, {
        body: { slug: newSlug, name: 'New' },
      });
      assert.equal(res.status, 403);
    });

    it('a platform admin creates a tenant with exactly one tenant.create audit row', async () => {
      const res = await call('POST', '/api/admin/tenants', cookies.platform, {
        body: { slug: newSlug, name: 'New parish' },
      });
      assert.equal(res.status, 201);
      const { tenant } = await res.json();
      assert.equal(await auditCount(app.pool, tenant.id, 'tenant.create'), 1);
    });

    it('a platform admin lists all tenants and renames one with an audit row', async () => {
      const list = await call('GET', '/api/admin/tenants', cookies.platform);
      const slugs = (await list.json()).tenants.map((t) => t.slug);
      assert.ok(slugs.includes(a) && slugs.includes(b) && slugs.includes(newSlug));

      const patched = await call('PATCH', `/api/admin/tenants/${newSlug}`, cookies.platform, {
        body: { name: 'New parish, renamed' },
      });
      assert.equal(patched.status, 200);
      const { tenant } = await patched.json();
      assert.equal(await auditCount(app.pool, tenant.id, 'tenant.update'), 1);
    });

    it('the tenant list is refused to ordinary users', async () => {
      const res = await call('GET', '/api/admin/tenants', cookies.viewerA);
      assert.equal(res.status, 403);
    });

    it('a duplicate tenant slug is 409', async () => {
      const res = await call('POST', '/api/admin/tenants', cookies.platform, {
        body: { slug: newSlug, name: 'Duplicate' },
      });
      assert.equal(res.status, 409);
    });
  });
});
