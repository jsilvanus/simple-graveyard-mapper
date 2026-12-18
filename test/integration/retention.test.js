import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { clearExpiredContacts } from '../../src/server/jobs/retention.js';
import { ownerPool, appPool, prepareDatabase } from './helpers.js';
import { createGraveyard, createTenant } from '../../src/server/services/tenancy.js';
import { suffix } from './auth-harness.js';
import { deleteExpiredSessions } from '../../src/server/auth/session.js';

const DAY = 24 * 60 * 60 * 1000;

describe('contact-data retention (P10)', () => {
  /** @type {import('pg').Pool} */
  let owner;
  /** @type {import('pg').Pool} */
  let app;
  const s = suffix();
  /** @type {{ tenantA: string, tenantB: string, gA: string, gB: string }} */
  let ids;
  const handledAt = new Date('2027-01-10T08:00:00Z');

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = appPool();
    const a = await createTenant(app, { slug: `ret-a-${s}`, name: 'A' });
    const b = await createTenant(app, { slug: `ret-b-${s}`, name: 'B' });
    const gA = await createGraveyard(app, { tenantSlug: a.slug, slug: 'g', name: 'A' });
    const gB = await createGraveyard(app, { tenantSlug: b.slug, slug: 'g', name: 'B' });
    ids = { tenantA: a.id, tenantB: b.id, gA: gA.id, gB: gB.id };

    for (const [tenant, graveyard] of [
      [ids.tenantA, ids.gA],
      [ids.tenantB, ids.gB],
    ]) {
      // Closed long ago: due. Closed recently: kept. Still open: kept.
      await owner.query(
        `INSERT INTO hide_requests (tenant_id, graveyard_id, grave_code, reason, contact_email, contact_phone, status, handled_at, handled_by, staff_note)
         VALUES ($1, $2, 'II.1.1', 'due', 'due@example.org', '+358 40 111 222', 'declined', $3, 'staff', 'muistiinpano')`,
        [tenant, graveyard, handledAt],
      );
      await owner.query(
        `INSERT INTO hide_requests (tenant_id, graveyard_id, grave_code, reason, contact_email, status, handled_at, handled_by)
         VALUES ($1, $2, 'II.1.2', 'recent', 'recent@example.org', 'accepted', $3, 'staff')`,
        [tenant, graveyard, new Date(handledAt.getTime() + 20 * DAY)],
      );
      await owner.query(
        `INSERT INTO hide_requests (tenant_id, graveyard_id, grave_code, reason, contact_email)
         VALUES ($1, $2, 'II.1.3', 'open', 'open@example.org')`,
        [tenant, graveyard],
      );
      await owner.query(
        `INSERT INTO error_reports (tenant_id, graveyard_id, message, contact_email, status, handled_at, handled_by)
         VALUES ($1, $2, 'vanha', 'report@example.org', 'closed', $3, 'staff')`,
        [tenant, graveyard, handledAt],
      );
    }
  });

  after(async () => {
    await app?.end();
    await owner?.end();
  });

  const contactOf = async (tenant, reason) =>
    (
      await owner.query(
        'SELECT contact_email, contact_phone, staff_note, contact_cleared_at FROM hide_requests WHERE tenant_id = $1 AND reason = $2',
        [tenant, reason],
      )
    ).rows[0];

  it('keeps contact data before the retention period has passed', async () => {
    const now = new Date(handledAt.getTime() + 29 * DAY);
    await clearExpiredContacts(owner, { now, days: 30 });
    const due = await contactOf(ids.tenantA, 'due');
    assert.equal(due.contact_email, 'due@example.org');
    assert.equal(due.contact_cleared_at, null);
  });

  it('clears closed rows past the period, across every tenant, and keeps the rest', async () => {
    const now = new Date(handledAt.getTime() + 31 * DAY);
    const cleared = await clearExpiredContacts(owner, { now, days: 30 });
    assert.ok(cleared.hide_requests >= 2, 'one due request per tenant');
    assert.ok(cleared.error_reports >= 2, 'one due report per tenant');

    for (const tenant of [ids.tenantA, ids.tenantB]) {
      const due = await contactOf(tenant, 'due');
      assert.equal(due.contact_email, null);
      assert.equal(due.contact_phone, null);
      assert.equal(due.staff_note, null);
      assert.equal(due.contact_cleared_at.toISOString(), now.toISOString());

      const recent = await contactOf(tenant, 'recent');
      assert.equal(recent.contact_email, 'recent@example.org', 'handled 20 days ago: kept');
      assert.equal(recent.contact_cleared_at, null);

      const open = await contactOf(tenant, 'open');
      assert.equal(open.contact_email, 'open@example.org', 'open requests are never cleared');
    }
  });

  it('does not clear a row twice', async () => {
    const later = new Date(handledAt.getTime() + 90 * DAY);
    await clearExpiredContacts(owner, { now: later, days: 30 });
    for (const tenant of [ids.tenantA, ids.tenantB]) {
      const recent = await contactOf(tenant, 'recent');
      assert.equal(recent.contact_email, null, 'the recent one is due by now');
      const due = await contactOf(tenant, 'due');
      assert.equal(
        due.contact_cleared_at.toISOString(),
        new Date(handledAt.getTime() + 31 * DAY).toISOString(),
      );
    }
  });
});

describe('session retention', () => {
  let owner;
  const now = new Date('2027-03-01T12:00:00Z');

  before(async () => {
    owner = ownerPool();
  });

  after(async () => {
    await owner?.end();
  });

  it('deletes absolute-expired and idle-expired sessions, preserving fresh sessions', async () => {
    const expiredIds = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)];
    await owner.query(
      `INSERT INTO sessions
         (id_hash, user_sub, user_name, auth_method, group_rights, expires_at, last_seen_at)
       VALUES
         ($1, 'expired:absolute', 'Expired Absolute', 'dev', '{}'::jsonb, $4, $5),
         ($2, 'expired:idle', 'Expired Idle', 'dev', '{}'::jsonb, $6, $7),
         ($3, 'fresh', 'Fresh', 'dev', '{}'::jsonb, $8, $9)
       ON CONFLICT (id_hash) DO UPDATE
       SET expires_at = EXCLUDED.expires_at, last_seen_at = EXCLUDED.last_seen_at`,
      [
        expiredIds[0],
        expiredIds[1],
        expiredIds[2],
        new Date(now.getTime() - 1),
        new Date(now.getTime() - 9 * 60 * 60 * 1000),
        new Date(now.getTime() + DAY),
        new Date(now.getTime() - 9 * 60 * 60 * 1000),
        new Date(now.getTime() + 24 * 60 * 60 * 1000),
        new Date(now.getTime() - 30 * 60 * 1000),
      ],
    );

    const deleted = await deleteExpiredSessions(owner, { now });

    const { rows } = await owner.query(
      'SELECT id_hash FROM sessions WHERE id_hash = ANY($1::text[])',
      [expiredIds],
    );
    assert.equal(deleted >= 2, true);
    assert.deepEqual(
      rows.map((row) => row.id_hash),
      ['3'.repeat(64)],
    );
  });
});
