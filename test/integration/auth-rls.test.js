import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { record } from '../../src/server/audit/audit.js';
import { withUserSub } from '../../src/server/auth/db.js';
import { withTenant, withTenantSlug } from '../../src/server/db/withTenant.js';
import { appPool, ownerPool, prepareDatabase } from './helpers.js';
import { makeTenant, suffix } from './auth-harness.js';

describe('migration 002: row-level security and the lookup-slug fix', () => {
  /** @type {import('pg').Pool} */
  let owner;
  /** @type {import('pg').Pool} */
  let app;
  let a;
  let b;
  const subject = `sub-${randomUUID()}`;
  const otherSubject = `other-${randomUUID()}`;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = appPool();
    const s = suffix();
    a = await makeTenant(app, `rls-a-${s}`, ['north', 'south']);
    b = await makeTenant(app, `rls-b-${s}`, ['north']);
  });

  after(async () => {
    await app.end();
    await owner.end();
  });

  it('the sessions table exists and is not tenant-scoped', async () => {
    const { rows } = await owner.query(
      "SELECT relrowsecurity FROM pg_class WHERE relname = 'sessions'",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].relrowsecurity, false);
  });

  it('audit_events and graveyard_grants have RLS enabled and forced', async () => {
    const { rows } = await owner.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class WHERE relname IN ('audit_events', 'graveyard_grants') ORDER BY relname`,
    );
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} RLS forced`);
    }
  });

  it('an audit event is visible only to its own tenant', async () => {
    const correlationId = await withTenant(app, a.tenant.id, (client) =>
      record(client, {
        tenantId: a.tenant.id,
        actorSub: subject,
        action: 'test.visible',
        target: 'a-only',
      }),
    );
    const seenByA = await withTenant(app, a.tenant.id, (client) =>
      client.query('SELECT correlation_id FROM audit_events WHERE correlation_id = $1', [
        correlationId,
      ]),
    );
    const seenByB = await withTenant(app, b.tenant.id, (client) =>
      client.query('SELECT correlation_id FROM audit_events WHERE correlation_id = $1', [
        correlationId,
      ]),
    );
    assert.equal(seenByA.rowCount, 1);
    assert.equal(seenByB.rowCount, 0);
  });

  it('an audit event cannot be written for another tenant', async () => {
    await assert.rejects(
      withTenant(app, a.tenant.id, (client) =>
        client.query(
          `INSERT INTO audit_events (tenant_id, actor_sub, action, target, correlation_id)
           VALUES ($1, 'x', 'test.injected', 'b', gen_random_uuid())`,
          [b.tenant.id],
        ),
      ),
      /row-level security/,
    );
  });

  it('audit events cannot be updated or deleted by the app role', async () => {
    const correlationId = await withTenant(app, a.tenant.id, (client) =>
      record(client, {
        tenantId: a.tenant.id,
        actorSub: subject,
        action: 'test.immutable',
        target: 'original',
      }),
    );
    const updated = await withTenant(app, a.tenant.id, (client) =>
      client.query("UPDATE audit_events SET target = 'changed' WHERE correlation_id = $1", [
        correlationId,
      ]),
    );
    const deleted = await withTenant(app, a.tenant.id, (client) =>
      client.query('DELETE FROM audit_events WHERE correlation_id = $1', [correlationId]),
    );
    assert.equal(updated.rowCount, 0);
    assert.equal(deleted.rowCount, 0);
    const still = await withTenant(app, a.tenant.id, (client) =>
      client.query('SELECT target FROM audit_events WHERE correlation_id = $1', [correlationId]),
    );
    assert.equal(still.rows[0].target, 'original');
  });

  it('a grant is visible only to its own tenant', async () => {
    const graveyardA = a.graveyards[0];
    await withTenant(app, a.tenant.id, (client) =>
      client.query(
        `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
         VALUES ($1, $2, $3, ARRAY['view'])`,
        [a.tenant.id, graveyardA.id, subject],
      ),
    );
    const seenByB = await withTenant(app, b.tenant.id, (client) =>
      client.query('SELECT 1 FROM graveyard_grants WHERE graveyard_id = $1', [graveyardA.id]),
    );
    assert.equal(seenByB.rowCount, 0);
  });

  it('a grant cannot point at a graveyard of another tenant', async () => {
    await assert.rejects(
      withTenant(app, a.tenant.id, (client) =>
        client.query(
          `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
           VALUES ($1, $2, $3, ARRAY['view'])`,
          [a.tenant.id, b.graveyards[0].id, 'cross-tenant'],
        ),
      ),
      /violates foreign key constraint/,
    );
  });

  it('a grant rejects an unknown right', async () => {
    await assert.rejects(
      withTenant(app, a.tenant.id, (client) =>
        client.query(
          `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
           VALUES ($1, $2, $3, ARRAY['fly'])`,
          [a.tenant.id, a.graveyards[1].id, 'bad-right'],
        ),
      ),
      /check constraint/,
    );
  });

  it('a user sees only their own grants', async () => {
    await withTenant(app, a.tenant.id, (client) =>
      client.query(
        `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
         VALUES ($1, $2, $3, ARRAY['graves'])`,
        [a.tenant.id, a.graveyards[1].id, otherSubject],
      ),
    );
    const mine = await withUserSub(app, subject, (client) =>
      client.query('SELECT user_sub FROM graveyard_grants'),
    );
    assert.ok(mine.rows.every((row) => row.user_sub === subject));
    assert.ok(mine.rowCount >= 1);
    const none = await app.query('SELECT 1 FROM graveyard_grants');
    assert.equal(none.rowCount, 0);
  });

  it('resolve_graveyard clears the lookup slug, so a later query in the same transaction sees no other tenant', async () => {
    // Inside a tenant-A transaction, resolve a graveyard of tenant B. Before the fix,
    // app.lookup_slug stayed set to B's slug for the rest of the transaction.
    const leaked = await withTenant(app, a.tenant.id, async (client) => {
      const resolved = await client.query('SELECT * FROM resolve_graveyard($1, $2)', [
        b.tenant.slug,
        'north',
      ]);
      assert.equal(resolved.rowCount, 1, 'the lookup itself still resolves');
      const setting = await client.query("SELECT current_setting('app.lookup_slug', true) AS s");
      assert.equal(setting.rows[0].s, '');
      return client.query('SELECT id FROM graveyards WHERE tenant_id = $1', [b.tenant.id]);
    });
    assert.equal(leaked.rowCount, 0);
  });

  it('resolve_graveyard clears the lookup slug after a tenant-slug lookup too', async () => {
    const remaining = await withTenantSlug(app, b.tenant.slug, async (client) => {
      await client.query('SELECT * FROM resolve_graveyard($1, $2)', [b.tenant.slug, 'north']);
      return client.query('SELECT id FROM tenants WHERE slug = $1', [b.tenant.slug]);
    });
    assert.equal(remaining.rowCount, 0);
  });
});
