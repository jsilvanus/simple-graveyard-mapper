import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { createGraveyard, createTenant } from '../../src/server/services/tenancy.js';
import { appPool, ownerPool, prepareDatabase } from './helpers.js';

const SHA = 'a'.repeat(64);

/**
 * One insert per tenant-owned table, run as the database owner for both
 * tenants. Tables created by later migrations are still checked by the catalog
 * tests; add their insert here to get the row-level isolation checks too.
 *
 * Each statement takes ($1 = tenant_id, $2 = graveyard_id, $3 = a unique tag).
 */
const SEEDS = {
  graveyard_grants: `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
    VALUES ($1, $2, 'user-' || $3, ARRAY['view'])`,
  audit_events: `INSERT INTO audit_events (tenant_id, graveyard_id, actor_sub, action, target, correlation_id)
    VALUES ($1, $2, 'actor', 'test.seed', 'target', gen_random_uuid())`,
  assets: `INSERT INTO assets (tenant_id, graveyard_id, kind, storage_key, mime, bytes, sha256,
      width, height, created_by)
    VALUES ($1, $2, 'photo', 'key-' || $3, 'image/png', 10, '${SHA}', 1, 1, 'tester')`,
  map_working_copies: `INSERT INTO map_working_copies (graveyard_id, tenant_id, svg, updated_by)
    VALUES ($2, $1, '<svg/>', 'tester')`,
  map_versions: `INSERT INTO map_versions (tenant_id, graveyard_id, version_no, svg, sha256, created_by)
    VALUES ($1, $2, 1, '<svg/>', '${SHA}', 'tester')`,
  idx_sections: `INSERT INTO idx_sections (tenant_id, graveyard_id, version_no, id, tag)
    VALUES ($1, $2, 1, 'sec-' || $3, 'path')`,
  idx_lines: `INSERT INTO idx_lines (tenant_id, graveyard_id, version_no, id)
    VALUES ($1, $2, 1, 'line-' || $3)`,
  idx_grave_points: `INSERT INTO idx_grave_points (tenant_id, graveyard_id, version_no, id)
    VALUES ($1, $2, 1, 'gp-' || $3)`,
  idx_features: `INSERT INTO idx_features (tenant_id, graveyard_id, version_no, id, layer, kind, tag)
    VALUES ($1, $2, 1, 'f-' || $3, 'features', 'misc', 'circle')`,
  import_runs: `INSERT INTO import_runs (tenant_id, graveyard_id, adapter, type, created_by)
    VALUES ($1, $2, 'hauta-prime', 'additive', 'tester')`,
  import_adapter_config: `INSERT INTO import_adapter_config (tenant_id, graveyard_id, adapter, config, updated_by)
    VALUES ($1, $2, 'hauta-prime', '{}'::jsonb, 'tester')`,
  graves: `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, name)
    VALUES ($1, $2, 'II.1.1', 'II', 1, 1, 'Name ' || $3)`,
  denied_codes: `INSERT INTO denied_codes (tenant_id, graveyard_id, grave_code, created_by)
    VALUES ($1, $2, 'II.1.2', 'tester')`,
  hide_requests: `INSERT INTO hide_requests (tenant_id, graveyard_id, grave_code, reason, contact_email)
    VALUES ($1, $2, 'II.1.4', 'syy', 'owner@example.org')`,
  error_reports: `INSERT INTO error_reports (tenant_id, graveyard_id, message, contact_email)
    VALUES ($1, $2, 'virhe', 'owner@example.org')`,
  ai_mapping_runs: `INSERT INTO ai_mapping_runs (tenant_id, graveyard_id, created_by, status,
      source_kind, source_id, rect, model, effort, prompt_version, crop_px, crop_overlap_px,
      crops_total, estimated_usd, reserved_usd)
    VALUES ($1, $2, 'tester', 'done', 'asset', gen_random_uuid(), '{}'::jsonb,
      'claude-opus-5-6', 'medium', 1, 1400, 350, 1, 0, 0)`,
  // MCP tables need a grant (and its client) to point at; created in the same statement.
  mcp_tenant_blocks: `WITH c AS (
      INSERT INTO mcp_clients (client_id, redirect_uris, kind)
      VALUES ('seed-' || gen_random_uuid()::text, ARRAY['http://127.0.0.1/cb'], 'dcr')
      RETURNING client_id),
    g AS (INSERT INTO mcp_grants (client_id, terms_version) SELECT client_id, '1' FROM c RETURNING id)
    INSERT INTO mcp_tenant_blocks (tenant_id, grant_id) SELECT $1, id FROM g`,
  mcp_usage: `WITH c AS (
      INSERT INTO mcp_clients (client_id, redirect_uris, kind)
      VALUES ('seed-' || gen_random_uuid()::text, ARRAY['http://127.0.0.1/cb'], 'dcr')
      RETURNING client_id),
    g AS (INSERT INTO mcp_grants (client_id, terms_version) SELECT client_id, '1' FROM c RETURNING id)
    INSERT INTO mcp_usage (tenant_id, grant_id, day, calls) SELECT $1, id, current_date, 1 FROM g`,
};

/** Passes only the parameters a statement uses (Postgres rejects extra ones). */
function params(sql, tenantId, graveyardId, tag) {
  // Pass only as many values as the statement has placeholders ($1 alone for the MCP seeds).
  const used = Math.max(0, ...[...sql.matchAll(/\$(\d)/g)].map((m) => Number(m[1])));
  return [tenantId, graveyardId, tag].slice(0, used);
}

/** import_rows needs a run id, so it is seeded after import_runs. */
const SEED_IMPORT_ROWS = `INSERT INTO import_rows (tenant_id, run_id, row_number, outcome, row)
  SELECT tenant_id, id, 1, 'to_insert', '{}'::jsonb FROM import_runs WHERE tenant_id = $1`;

/** import_missing needs a run and a grave, so it is seeded last (P12d). */
const SEED_IMPORT_MISSING = `INSERT INTO import_missing (tenant_id, run_id, grave_id, decision)
  SELECT r.tenant_id, r.id, g.id, NULL FROM import_runs r JOIN graves g ON g.graveyard_id = r.graveyard_id
   WHERE r.tenant_id = $1`;

describe('every tenant-owned table has row-level security', () => {
  /** @type {import('pg').Pool} */
  let owner;
  /** @type {import('pg').Pool} */
  let app;
  let tenantA;
  let tenantB;
  let graveyardA;
  let graveyardB;
  /** @type {string[]} */
  let tenantTables;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = appPool();

    const suffix = randomUUID().slice(0, 8);
    tenantA = await createTenant(app, { slug: `all-a-${suffix}`, name: 'All A' });
    tenantB = await createTenant(app, { slug: `all-b-${suffix}`, name: 'All B' });
    graveyardA = await createGraveyard(app, { tenantSlug: tenantA.slug, slug: 'g', name: 'A' });
    graveyardB = await createGraveyard(app, { tenantSlug: tenantB.slug, slug: 'g', name: 'B' });

    const { rows } = await owner.query(
      `SELECT c.relname FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY c.relname`,
    );
    tenantTables = rows.map((row) => row.relname);

    for (const [tenant, graveyard, tag] of [
      [tenantA, graveyardA, 'a'],
      [tenantB, graveyardB, 'b'],
    ]) {
      for (const sql of Object.values(SEEDS)) {
        await owner.query(sql, params(sql, tenant.id, graveyard.id, tag));
      }
      await owner.query(SEED_IMPORT_ROWS, [tenant.id]);
      await owner.query(SEED_IMPORT_MISSING, [tenant.id]);
    }
  });

  after(async () => {
    await app.end();
    await owner.end();
  });

  it('finds the tenant-owned tables from migrations 001 to 007', () => {
    for (const table of [...Object.keys(SEEDS), 'import_rows', 'graveyards']) {
      assert.ok(tenantTables.includes(table), `${table} has a tenant_id column`);
    }
  });

  it('enables and forces RLS, with at least one policy, on every table with a tenant_id', async () => {
    for (const table of tenantTables) {
      const { rows } = await owner.query(
        `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)::int AS policies
           FROM pg_class c WHERE c.relname = $1 AND c.relnamespace = 'public'::regnamespace`,
        [table],
      );
      assert.equal(rows[0].enabled, true, `${table}: RLS enabled`);
      assert.equal(rows[0].forced, true, `${table}: RLS forced`);
      assert.ok(rows[0].policies >= 1, `${table}: has a policy`);
    }
  });

  it('seeds a row for each seeded table and both tenants', async () => {
    for (const table of [...Object.keys(SEEDS), 'import_rows']) {
      const { rows } = await owner.query(
        `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = ANY($1)`,
        [[tenantA.id, tenantB.id]],
      );
      assert.ok(rows[0].n >= 2, `${table} has rows for both tenants`);
    }
  });

  it("a tenant context sees only its own tenant's rows in each seeded table", async () => {
    for (const table of [...Object.keys(SEEDS), 'import_rows']) {
      const seen = await withTenant(app, tenantA.id, async (client) => {
        const result = await client.query(
          `SELECT DISTINCT tenant_id FROM ${table} WHERE tenant_id = ANY($1)`,
          [[tenantA.id, tenantB.id]],
        );
        return result.rows.map((row) => row.tenant_id);
      });
      assert.deepEqual(seen, [tenantA.id], `${table}: only tenant A is visible to tenant A`);
    }
  });

  it('a query without tenant context sees no rows in any tenant-owned table', async () => {
    for (const table of tenantTables) {
      const { rows } = await app.query(`SELECT count(*)::int AS n FROM ${table}`);
      assert.equal(rows[0].n, 0, `${table}: no rows without context`);
    }
  });

  it("a tenant context cannot insert a row for another tenant's graveyard", async () => {
    for (const [table, sql] of Object.entries(SEEDS)) {
      await assert.rejects(
        withTenant(app, tenantA.id, (client) =>
          client.query(sql, params(sql, tenantB.id, graveyardB.id, `x-${table}`)),
        ),
        `${table}: insert for tenant B under tenant A must fail`,
      );
    }
  });
});
