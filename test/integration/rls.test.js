import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { createGraveyard, createTenant } from '../../src/server/services/tenancy.js';
import { APP_ROLE, appPool, ownerPool, prepareDatabase } from './helpers.js';

describe('row-level security between tenants', () => {
  /** @type {import('pg').Pool} */
  let owner;
  /** @type {import('pg').Pool} */
  let app;
  let tenantA;
  let tenantB;
  let graveyardA;
  let graveyardB;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = appPool();

    const suffix = randomUUID().slice(0, 8);
    tenantA = await createTenant(app, { slug: `rls-a-${suffix}`, name: 'Tenant A' });
    tenantB = await createTenant(app, { slug: `rls-b-${suffix}`, name: 'Tenant B' });
    graveyardA = await createGraveyard(app, {
      tenantSlug: tenantA.slug,
      slug: 'north',
      name: 'North A',
    });
    graveyardB = await createGraveyard(app, {
      tenantSlug: tenantB.slug,
      slug: 'north',
      name: 'North B',
    });
  });

  after(async () => {
    await app.end();
    await owner.end();
  });

  it('runs the app pool as a non-owner role, so RLS applies', async () => {
    const { rows } = await app.query('SELECT current_user AS user');
    assert.equal(rows[0].user, APP_ROLE);
  });

  it('a tenant context sees only its own graveyards', async () => {
    const ids = [graveyardA.id, graveyardB.id];
    const rows = await withTenant(app, tenantA.id, async (client) => {
      const result = await client.query('SELECT id FROM graveyards WHERE id = ANY($1)', [ids]);
      return result.rows;
    });
    assert.deepEqual(
      rows.map((row) => row.id),
      [graveyardA.id],
    );
  });

  it('a tenant context sees only its own tenant row', async () => {
    const ids = [tenantA.id, tenantB.id];
    const rows = await withTenant(app, tenantB.id, async (client) => {
      const result = await client.query('SELECT id FROM tenants WHERE id = ANY($1)', [ids]);
      return result.rows;
    });
    assert.deepEqual(
      rows.map((row) => row.id),
      [tenantB.id],
    );
  });

  it('a query without tenant context sees no tenant-owned rows', async () => {
    const ids = [graveyardA.id, graveyardB.id];
    const graveyards = await app.query('SELECT id FROM graveyards WHERE id = ANY($1)', [ids]);
    const tenants = await app.query('SELECT id FROM tenants WHERE id = ANY($1)', [
      [tenantA.id, tenantB.id],
    ]);
    assert.equal(graveyards.rowCount, 0);
    assert.equal(tenants.rowCount, 0);
  });

  it("a tenant context cannot update another tenant's graveyard", async () => {
    const result = await withTenant(app, tenantA.id, (client) =>
      client.query('UPDATE graveyards SET name = $1 WHERE id = $2', ['hijacked', graveyardB.id]),
    );
    assert.equal(result.rowCount, 0);
    // Read it back as its own tenant. FORCE RLS hides it from the owner without context.
    const { rows } = await withTenant(app, tenantB.id, (client) =>
      client.query('SELECT name FROM graveyards WHERE id = $1', [graveyardB.id]),
    );
    assert.equal(rows[0].name, 'North B');
  });

  it('a tenant context cannot insert a graveyard for another tenant', async () => {
    await assert.rejects(
      withTenant(app, tenantA.id, (client) =>
        client.query('INSERT INTO graveyards (tenant_id, slug, name) VALUES ($1, $2, $3)', [
          tenantB.id,
          'injected',
          'Injected',
        ]),
      ),
      /row-level security/,
    );
  });

  it('public lookup resolves a graveyard by tenant and graveyard slug without context', async () => {
    const { rows } = await app.query('SELECT * FROM resolve_graveyard($1, $2)', [
      tenantB.slug,
      'north',
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].graveyard_id, graveyardB.id);
    assert.equal(rows[0].graveyard_name, 'North B');
  });

  it('public lookup does not return a graveyard of another tenant', async () => {
    const { rows } = await app.query('SELECT * FROM resolve_graveyard($1, $2)', [
      tenantA.slug,
      'unknown-slug',
    ]);
    assert.equal(rows.length, 0);
  });

  it('rejects a malformed tenant id before touching the database', async () => {
    await assert.rejects(
      withTenant(app, 'not-a-uuid', async () => {}),
      TypeError,
    );
  });
});
