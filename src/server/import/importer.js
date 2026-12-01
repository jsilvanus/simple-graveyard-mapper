/**
 * Import runs: dry run, commit, discard. Every function takes a client that
 * already runs inside withTenant, so RLS limits it to the tenant.
 *
 * Personal data: parsed rows live in import_rows only between the dry run and
 * its commit or discard, and are dropped then. Counts and audit events never
 * contain names or codes.
 */
import { record } from '../audit/audit.js';
import { HttpError } from '../middleware/errors.js';
import { isDenied } from '../graves/denied.js';
import { classify, lineKey, OUTCOMES } from './classify.js';
import { findAdapter } from './adapters/index.js';

/** Examples returned per outcome for the staff UI. */
export const EXAMPLE_LIMIT = 200;
/** Rows per multi-row statement. */
const CHUNK = 500;
/** How long a dry run stays committable. */
export const RUN_TTL_SQL = "now() + interval '1 day'";

/**
 * Adapter config for one graveyard: the stored config, or the adapter defaults.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {ReturnType<typeof findAdapter>} adapter
 */
export async function loadAdapterConfig(client, graveyardId, adapter) {
  const { rows } = await client.query(
    'SELECT config FROM import_adapter_config WHERE graveyard_id = $1 AND adapter = $2',
    [graveyardId, adapter.name],
  );
  if (rows[0]) return { config: rows[0].config, stored: true };
  return { config: adapter.defaults(), stored: false };
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<Set<string>>}
 */
async function loadDenied(client, graveyardId) {
  const { rows } = await client.query(
    'SELECT grave_code FROM denied_codes WHERE graveyard_id = $1',
    [graveyardId],
  );
  return new Set(rows.map((row) => row.grave_code));
}

/**
 * Lines of the latest published index, or null when no map is published.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<Set<string> | null>}
 */
async function loadMappedLines(client, graveyardId) {
  const { rows: latest } = await client.query(
    'SELECT max(version_no) AS version_no FROM map_versions WHERE graveyard_id = $1',
    [graveyardId],
  );
  const versionNo = latest[0]?.version_no;
  if (versionNo === null || versionNo === undefined) return null;
  const { rows } = await client.query(
    `SELECT DISTINCT section, line FROM idx_lines
      WHERE graveyard_id = $1 AND version_no = $2`,
    [graveyardId, versionNo],
  );
  return new Set(rows.map((row) => lineKey(row.section, row.line)));
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 */
export async function loadGraves(client, graveyardId) {
  const { rows } = await client.query(
    `SELECT id, grave_code, name, status, section, line,
            birth_date::text, death_date::text, birth_year, death_year
       FROM graves WHERE graveyard_id = $1`,
    [graveyardId],
  );
  return rows;
}

/**
 * Creates a dry run: classifies every row and stores the outcome of each.
 * Nothing is written to graves.
 *
 * @param {import('pg').PoolClient} client
 * @param {{
 *   tenantId: string,
 *   graveyardId: string,
 *   userSub: string,
 *   adapterName: string,
 *   type: 'additive' | 'replacing',
 *   buffer: Buffer,
 *   removedClient: number,
 * }} input
 */
export async function createDryRun(client, input) {
  const adapter = findAdapter(input.adapterName);
  if (!adapter) throw new HttpError(404, 'Unknown import adapter');

  // Expired dry runs are discarded before a new one starts, so their rows go.
  await client.query(
    `DELETE FROM import_rows WHERE run_id IN (
       SELECT id FROM import_runs
        WHERE graveyard_id = $1 AND status = 'dry_run' AND expires_at < now())`,
    [input.graveyardId],
  );
  await client.query(
    `DELETE FROM import_missing WHERE run_id IN (
       SELECT id FROM import_runs
        WHERE graveyard_id = $1 AND status = 'dry_run' AND expires_at < now())`,
    [input.graveyardId],
  );
  await client.query(
    `UPDATE import_runs SET status = 'discarded', decided_at = now()
      WHERE graveyard_id = $1 AND status = 'dry_run' AND expires_at < now()`,
    [input.graveyardId],
  );

  const { config } = await loadAdapterConfig(client, input.graveyardId, adapter);
  let rawRows;
  try {
    rawRows = adapter.parse(input.buffer, config);
  } catch {
    throw new HttpError(400, 'The file could not be read');
  }

  // One client runs one query at a time: pg queues concurrent queries on the
  // same client, and a Promise.all here only triggers its deprecation warning.
  const denied = await loadDenied(client, input.graveyardId);
  const graves = await loadGraves(client, input.graveyardId);
  const mappedLines = await loadMappedLines(client, input.graveyardId);
  const result = classify({
    rawRows,
    adapter,
    config,
    type: input.type,
    denied,
    graves,
    mappedLines,
  });
  const counts = { removed_client: input.removedClient, ...result.counts };
  const plan = {
    lines: result.lines,
    map_checked: mappedLines !== null,
    scope_count: result.counts.scope_count ?? 0,
    missing_count: result.missing.length,
  };

  const { rows: created } = await client.query(
    `INSERT INTO import_runs (tenant_id, graveyard_id, adapter, type, counts, plan, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, ${RUN_TTL_SQL})
     RETURNING id`,
    [
      input.tenantId,
      input.graveyardId,
      adapter.name,
      input.type,
      JSON.stringify(counts),
      JSON.stringify(plan),
      input.userSub,
    ],
  );
  const runId = created[0].id;
  await insertRunRows(client, input.tenantId, runId, result.rows);
  await insertMissing(client, input.tenantId, runId, result.missing);
  return getRun(client, input.graveyardId, runId);
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} tenantId
 * @param {string} runId
 * @param {{ rowNumber: number, outcome: string, row: object }[]} rows
 */
async function insertRunRows(client, tenantId, runId, rows) {
  for (let start = 0; start < rows.length; start += CHUNK) {
    const slice = rows.slice(start, start + CHUNK);
    await client.query(
      `INSERT INTO import_rows (tenant_id, run_id, row_number, outcome, row)
       SELECT $1::uuid, $2::uuid, t.row_number, t.outcome, t.row::jsonb
         FROM unnest($3::int[], $4::text[], $5::text[]) AS t(row_number, outcome, row)`,
      [
        tenantId,
        runId,
        slice.map((item) => item.rowNumber),
        slice.map((item) => item.outcome),
        slice.map((item) => JSON.stringify(item.row)),
      ],
    );
  }
}

/**
 * Stores the missing graves of a dry run. Their decisions start undecided.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} tenantId
 * @param {string} runId
 * @param {{ grave_id: string, possible_change_name: string | null }[]} missing
 */
async function insertMissing(client, tenantId, runId, missing) {
  for (let start = 0; start < missing.length; start += CHUNK) {
    const slice = missing.slice(start, start + CHUNK);
    await client.query(
      `INSERT INTO import_missing (tenant_id, run_id, grave_id, possible_change_name)
       SELECT $1::uuid, $2::uuid, t.grave_id::uuid, t.possible_change_name
         FROM unnest($3::text[], $4::text[]) AS t(grave_id, possible_change_name)`,
      [
        tenantId,
        runId,
        slice.map((item) => item.grave_id),
        slice.map((item) => item.possible_change_name),
      ],
    );
  }
}

/**
 * Run report: counts, warnings, and up to EXAMPLE_LIMIT rows per outcome while
 * the run is undecided. Examples are for the staff UI only.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} runId
 */
export async function getRun(client, graveyardId, runId) {
  const { rows } = await client.query(
    `SELECT id, adapter, type, status, counts, plan, created_at, expires_at, decided_at
       FROM import_runs WHERE id = $1 AND graveyard_id = $2`,
    [runId, graveyardId],
  );
  const run = rows[0];
  if (!run) throw new HttpError(404, 'Import not found');

  const warnings = [];
  if (run.status === 'dry_run' && run.plan.map_checked === false) warnings.push('no_published_map');

  const examples = {};
  if (run.status === 'dry_run') {
    for (const outcome of OUTCOMES) examples[outcome] = [];
    const { rows: sample } = await client.query(
      `SELECT outcome, row FROM (
         SELECT outcome, row, row_number,
                row_number() OVER (PARTITION BY outcome ORDER BY row_number) AS rn
           FROM import_rows WHERE run_id = $1
       ) numbered
       WHERE rn <= $2
       ORDER BY outcome, row_number`,
      [runId, EXAMPLE_LIMIT],
    );
    for (const item of sample) examples[item.outcome].push(item.row);
  }

  return {
    run: {
      id: run.id,
      adapter: run.adapter,
      type: run.type,
      status: run.status,
      counts: run.counts,
      warnings,
      created_at: run.created_at,
      expires_at: run.expires_at,
      decided_at: run.decided_at,
    },
    examples,
  };
}

/**
 * Fetches a dry run for update and checks it can still be decided.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} runId
 */
async function lockUndecidedRun(client, graveyardId, runId) {
  const { rows } = await client.query(
    `SELECT id, adapter, type, status, counts, plan, expires_at
       FROM import_runs WHERE id = $1 AND graveyard_id = $2 FOR UPDATE`,
    [runId, graveyardId],
  );
  const run = rows[0];
  if (!run) throw new HttpError(404, 'Import not found');
  if (run.status !== 'dry_run') {
    throw new HttpError(409, 'This import has already been committed or discarded');
  }
  if (new Date(run.expires_at).getTime() < Date.now()) {
    await client.query(
      `UPDATE import_runs SET status = 'discarded', decided_at = now() WHERE id = $1`,
      [runId],
    );
    await client.query('DELETE FROM import_rows WHERE run_id = $1', [runId]);
    await client.query('DELETE FROM import_missing WHERE run_id = $1', [runId]);
    throw new HttpError(410, 'This import has expired; upload the file again');
  }
  return run;
}

/**
 * Inserts grave rows in chunks. Existing (code, name) pairs are left alone.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, runId: string, graves: object[] }} input
 * @returns {Promise<number>} rows inserted
 */
export async function insertGraves(client, { tenantId, graveyardId, runId, graves }) {
  let inserted = 0;
  for (let start = 0; start < graves.length; start += CHUNK) {
    const slice = graves.slice(start, start + CHUNK);
    const { rowCount } = await client.query(
      `INSERT INTO graves
         (tenant_id, graveyard_id, grave_code, section, line, place, slot, name,
          birth_date, death_date, birth_year, death_year, status, import_run_id)
       SELECT $1::uuid, $2::uuid, t.grave_code, t.section, t.line, t.place, t.slot, t.name,
              t.birth_date, t.death_date, t.birth_year, t.death_year, 'active', $3::uuid
         FROM unnest(
           $4::text[], $5::text[], $6::int[], $7::int[], $8::text[], $9::text[],
           $10::date[], $11::date[], $12::int[], $13::int[]
         ) AS t(grave_code, section, line, place, slot, name,
                birth_date, death_date, birth_year, death_year)
       ON CONFLICT (graveyard_id, grave_code, name) DO NOTHING`,
      [
        tenantId,
        graveyardId,
        runId,
        slice.map((g) => g.grave_code),
        slice.map((g) => g.section),
        slice.map((g) => g.line),
        slice.map((g) => g.place),
        slice.map((g) => g.slot ?? null),
        slice.map((g) => g.name),
        slice.map((g) => g.birth_date ?? null),
        slice.map((g) => g.death_date ?? null),
        slice.map((g) => g.birth_year ?? null),
        slice.map((g) => g.death_year ?? null),
      ],
    );
    inserted += rowCount;
  }
  return inserted;
}

/**
 * Scope graves of a dry run as they are now: the count, and the stored ids of
 * the missing graves that still exist.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, runId: string, type: string, lines: [string, number][] }} input
 */
async function scopeSnapshot(client, { graveyardId, runId, type, lines }) {
  const { rows } = await client.query(
    `SELECT g.id, g.section, g.line FROM graves g
      WHERE g.graveyard_id = $1
        AND ($2 = 'full' OR EXISTS (
              SELECT 1 FROM unnest($3::text[], $4::int[]) AS l(section, line)
               WHERE l.section = g.section AND l.line = g.line))`,
    [graveyardId, type, lines.map((pair) => pair[0]), lines.map((pair) => pair[1])],
  );
  const { rows: missingRows } = await client.query(
    'SELECT count(*)::int AS n FROM import_missing WHERE run_id = $1',
    [runId],
  );
  return { scopeCount: rows.length, missingCount: missingRows[0].n };
}

/**
 * Commits a dry run in one transaction. Nothing is deleted without a decision:
 * every missing grave must have one (keep, hide or remove), and the scope must
 * not have changed since the dry run. The deny list is read again, so a code
 * denied after the dry run is still excluded.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, runId: string, userSub: string }} input
 */
export async function commitRun(client, input) {
  const run = await lockUndecidedRun(client, input.graveyardId, input.runId);
  const denied = await loadDenied(client, input.graveyardId);

  const { rows: undecided } = await client.query(
    `SELECT count(*)::int AS n FROM import_missing WHERE run_id = $1 AND decision IS NULL`,
    [input.runId],
  );
  if (undecided[0].n > 0) {
    throw new HttpError(409, 'Decide every missing grave before committing', {
      details: { code: 'missing_undecided', undecided: undecided[0].n },
    });
  }

  if (run.type !== 'additive') {
    const snap = await scopeSnapshot(client, {
      graveyardId: input.graveyardId,
      runId: input.runId,
      type: run.type,
      lines: run.plan.lines ?? [],
    });
    if (snap.scopeCount !== run.plan.scope_count || snap.missingCount !== run.plan.missing_count) {
      throw new HttpError(409, 'The graves changed since the dry run; upload the file again', {
        details: { code: 'graves_changed' },
      });
    }
  }

  const { rows } = await client.query(
    `SELECT row, outcome FROM import_rows WHERE run_id = $1 ORDER BY row_number`,
    [input.runId],
  );
  const toInsert = [];
  const toUpdate = [];
  let deniedAtCommit = 0;
  for (const { row, outcome } of rows) {
    if (outcome === 'existing' && row.dates_changed) toUpdate.push(row);
    if (outcome !== 'to_insert') continue;
    if (isDenied(denied, row.grave_code)) deniedAtCommit += 1;
    else toInsert.push(row);
  }

  const updated = await updateDates(client, input.graveyardId, toUpdate);
  const inserted = await insertGraves(client, {
    tenantId: input.tenantId,
    graveyardId: input.graveyardId,
    runId: input.runId,
    graves: toInsert,
  });

  const decided = await client.query(
    `SELECT m.decision, count(*)::int AS n FROM import_missing m
      WHERE m.run_id = $1 GROUP BY m.decision`,
    [input.runId],
  );
  const byDecision = Object.fromEntries(decided.rows.map((r) => [r.decision, r.n]));
  const hidden = await client.query(
    `UPDATE graves g SET status = 'hidden'
       FROM import_missing m
      WHERE m.run_id = $1 AND m.decision = 'hide' AND g.id = m.grave_id`,
    [input.runId],
  );
  const removed = await client.query(
    `DELETE FROM graves g USING import_missing m
      WHERE m.run_id = $1 AND m.decision = 'remove' AND g.id = m.grave_id`,
    [input.runId],
  );

  const committed = {
    inserted,
    updated,
    kept: byDecision.keep ?? 0,
    hidden: hidden.rowCount,
    removed: removed.rowCount,
    denied_at_commit: deniedAtCommit,
    skipped_conflict: toInsert.length - inserted,
  };
  const summary = { ...run.counts, committed };
  await client.query(
    `UPDATE import_runs SET status = 'committed', counts = $2, decided_at = now() WHERE id = $1`,
    [input.runId, JSON.stringify(summary)],
  );
  await client.query('DELETE FROM import_rows WHERE run_id = $1', [input.runId]);
  await client.query('DELETE FROM import_missing WHERE run_id = $1', [input.runId]);
  await record(client, {
    tenantId: input.tenantId,
    graveyardId: input.graveyardId,
    actorSub: input.userSub,
    action: 'import.commit',
    target: run.adapter,
    after: {
      type: run.type,
      inserted: committed.inserted,
      updated: committed.updated,
      kept: committed.kept,
      hidden: committed.hidden,
      removed: committed.removed,
      counts: countsOnly(run.counts),
    },
  });
  return { run_id: input.runId, committed };
}

/**
 * Applies the file's dates to matched graves whose dates changed. The file's
 * four date fields replace the stored ones, so the birth/year CHECK holds.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {object[]} rows
 * @returns {Promise<number>}
 */
async function updateDates(client, graveyardId, rows) {
  let updated = 0;
  for (let start = 0; start < rows.length; start += CHUNK) {
    const slice = rows.slice(start, start + CHUNK);
    const { rowCount } = await client.query(
      `UPDATE graves g SET
              birth_date = CASE WHEN t.birth_date IS NOT NULL THEN t.birth_date
                                WHEN t.birth_year IS NOT NULL THEN NULL ELSE g.birth_date END,
              birth_year = CASE WHEN t.birth_year IS NOT NULL THEN t.birth_year
                                WHEN t.birth_date IS NOT NULL THEN NULL ELSE g.birth_year END,
              death_date = CASE WHEN t.death_date IS NOT NULL THEN t.death_date
                                WHEN t.death_year IS NOT NULL THEN NULL ELSE g.death_date END,
              death_year = CASE WHEN t.death_year IS NOT NULL THEN t.death_year
                                WHEN t.death_date IS NOT NULL THEN NULL ELSE g.death_year END
         FROM unnest($2::text[], $3::text[], $4::date[], $5::date[], $6::int[], $7::int[])
              AS t(grave_code, name, birth_date, death_date, birth_year, death_year)
        WHERE g.graveyard_id = $1 AND g.grave_code = t.grave_code AND g.name = t.name`,
      [
        graveyardId,
        slice.map((r) => r.grave_code),
        slice.map((r) => r.name),
        slice.map((r) => r.birth_date ?? null),
        slice.map((r) => r.death_date ?? null),
        slice.map((r) => r.birth_year ?? null),
        slice.map((r) => r.death_year ?? null),
      ],
    );
    updated += rowCount;
  }
  return updated;
}

/**
 * Locks an undecided run for a change to its missing decisions, so a decision
 * and a commit cannot interleave.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @param {string} runId
 */
export async function lockForDecisions(client, graveyardId, runId) {
  return lockUndecidedRun(client, graveyardId, runId);
}

/** Decision values accepted for a missing grave. */
export const DECISIONS = Object.freeze(['keep', 'hide', 'remove']);

/**
 * Sets decisions. Either explicit ids, or one decision for every missing grave
 * of the run (optionally only the undecided ones). Ids not in the run are
 * ignored.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, runId: string, userSub: string, decisions?: {grave_id: string, decision: string}[], all?: { decision: string, filter?: 'undecided' | 'all' } }} input
 */
export async function setDecisions(client, input) {
  await lockUndecidedRun(client, input.graveyardId, input.runId);
  let updated = 0;
  if (input.all) {
    const onlyUndecided = input.all.filter === 'undecided';
    const res = await client.query(
      `UPDATE import_missing SET decision = $2
        WHERE run_id = $1 AND ($3::boolean = false OR decision IS NULL)`,
      [input.runId, input.all.decision, onlyUndecided],
    );
    updated = res.rowCount;
  } else {
    const ids = input.decisions ?? [];
    for (const item of ids) {
      const res = await client.query(
        `UPDATE import_missing SET decision = $3 WHERE run_id = $1 AND grave_id = $2`,
        [input.runId, item.grave_id, item.decision],
      );
      updated += res.rowCount;
    }
  }
  return { run_id: input.runId, updated };
}

/**
 * One page of missing graves (50 per page), keyset-paged by code and id.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, runId: string, filter: 'undecided' | 'all', cursor?: [string, string] | null }} input
 */
export async function listMissing(client, { graveyardId, runId, filter, cursor }) {
  const { rows: run } = await client.query(
    'SELECT status FROM import_runs WHERE id = $1 AND graveyard_id = $2',
    [runId, graveyardId],
  );
  if (!run[0]) throw new HttpError(404, 'Import not found');
  if (run[0].status !== 'dry_run') throw new HttpError(409, 'This import is no longer open');
  const { rows } = await client.query(
    `SELECT g.id AS grave_id, g.grave_code, g.name, g.status,
            coalesce(g.birth_date::text, g.birth_year::text) AS birth,
            coalesce(g.death_date::text, g.death_year::text) AS death,
            m.possible_change_name, m.decision
       FROM import_missing m JOIN graves g ON g.id = m.grave_id
      WHERE m.run_id = $1
        AND ($2::boolean = false OR m.decision IS NULL)
        AND ($3::text IS NULL OR (g.grave_code, g.id) > ($3::text, $4::uuid))
      ORDER BY g.grave_code, g.id
      LIMIT 51`,
    [runId, filter === 'undecided', cursor?.[0] ?? null, cursor?.[1] ?? null],
  );
  const page = rows.slice(0, 50);
  const last = page[page.length - 1];
  const hasMore = rows.length > 50;
  return {
    items: page,
    next_cursor: hasMore && last ? [last.grave_code, last.grave_id] : null,
  };
}

/**
 * Discards a dry run and drops its rows.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, runId: string, userSub: string }} input
 */
export async function discardRun(client, input) {
  const run = await lockUndecidedRun(client, input.graveyardId, input.runId);
  await client.query('DELETE FROM import_rows WHERE run_id = $1', [input.runId]);
  await client.query('DELETE FROM import_missing WHERE run_id = $1', [input.runId]);
  await client.query(
    `UPDATE import_runs SET status = 'discarded', decided_at = now() WHERE id = $1`,
    [input.runId],
  );
  await record(client, {
    tenantId: input.tenantId,
    graveyardId: input.graveyardId,
    actorSub: input.userSub,
    action: 'import.discard',
    target: run.adapter,
    after: { type: run.type, counts: countsOnly(run.counts) },
  });
  return { run_id: input.runId, status: 'discarded' };
}

/** @param {Record<string, unknown>} counts numbers only */
function countsOnly(counts) {
  return Object.fromEntries(
    Object.entries(counts).filter(([, value]) => typeof value === 'number'),
  );
}
