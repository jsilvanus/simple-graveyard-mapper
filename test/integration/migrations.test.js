import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runMigrations } from '../../src/server/db/migrate.js';
import { ownerPool } from './helpers.js';

describe('migrations', () => {
  /** @type {import('pg').Pool} */
  let owner;

  before(() => {
    owner = ownerPool();
  });

  after(async () => {
    await owner.end();
  });

  it('applies the pending migrations and records them', async () => {
    await runMigrations(owner);
    const { rows } = await owner.query('SELECT name FROM schema_migrations ORDER BY name');
    assert.ok(rows.some((row) => row.name === '001_init.sql'));
  });

  it('is idempotent: a second run applies nothing', async () => {
    const applied = await runMigrations(owner);
    assert.deepEqual(applied, []);
  });

  it('enables and forces row-level security on the tenant tables', async () => {
    const { rows } = await owner.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class
        WHERE relname IN ('tenants', 'graveyards')
        ORDER BY relname`,
    );
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} RLS forced`);
    }
  });

  it('rolls back a failing migration and does not record it', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sigma-migrations-'));
    try {
      await writeFile(
        path.join(dir, '001_broken.sql'),
        'CREATE TABLE should_not_survive (id int);\nSELECT * FROM no_such_table;\n',
      );
      await assert.rejects(runMigrations(owner, { dir }), /Migration 001_broken\.sql failed/);

      const { rows } = await owner.query(
        "SELECT 1 FROM schema_migrations WHERE name = '001_broken.sql'",
      );
      assert.equal(rows.length, 0);
      const { rows: tables } = await owner.query(
        "SELECT 1 FROM information_schema.tables WHERE table_name = 'should_not_survive'",
      );
      assert.equal(tables.length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
