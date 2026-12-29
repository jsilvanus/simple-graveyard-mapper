/**
 * Database steps of an agent run, as the agent's routes use them. Every request
 * is checked in one place (tenant switch, run, executor, status, key, expiry);
 * any failure is the same 401, so nothing can be probed. Answers are stored with
 * the run row locked, so two answers at once lose nothing.
 */
import { record } from '../audit/audit.js';
import { resolveGraveyard } from '../auth/db.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import { PROMPT_VERSION } from './prompt.js';
import { MAX_AGENT_CROPS, keyMatches } from './agent.js';
import { findCrops } from './rowPlan.js';
import { advanceStaged, stagedSummary, storedRowsOf } from './stagedRun.js';
import { mergeCropResults } from './merge.js';
import { auditRun, expireStaleRuns, loadPlan } from './runs.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,63}$/;
export const UNAUTHORIZED_MESSAGE = 'The key is not valid for this run';

/** The one refusal of every agent request. */
export function unauthorized() {
  return new HttpError(401, UNAUTHORIZED_MESSAGE);
}

/**
 * Runs fn in a transaction for the run's tenant, after the key has been checked.
 * With `lock`, the run row stays locked until fn returns. A finished run answers
 * only the run's own GET (`allowFinished`); every other call gets 409.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {{ tenantSlug: string, graveyardSlug: string, runId: string, key: string | null,
 *   lock?: boolean, allowFinished?: boolean }} input
 * @param {(client: import('pg').PoolClient, ctx: AgentCtx) => Promise<T>} fn
 * @typedef {{ tenantId: string, graveyardId: string, run: Record<string, any> }} AgentCtx
 * @returns {Promise<T>}
 */
export async function withAgentRun(
  pool,
  { tenantSlug, graveyardSlug, runId, key, lock = false, allowFinished = false },
  fn,
) {
  if (!SLUG.test(tenantSlug) || !SLUG.test(graveyardSlug) || !UUID.test(runId)) {
    throw unauthorized();
  }
  const resolved = await resolveGraveyard(pool, tenantSlug, graveyardSlug);
  if (!resolved) throw unauthorized();
  const { tenantId, graveyardId } = resolved;
  return withTenant(pool, tenantId, async (client) => {
    const run = await loadKeyedRun(client, { tenantId, graveyardId, runId, key, lock });
    if (run.status === 'done' && !allowFinished) throw new HttpError(409, 'The run is finished');
    return fn(client, { tenantId, graveyardId, run });
  });
}

/**
 * The run, when the tenant switch is on, the run is a running or finished agent run
 * of this graveyard, and the key is the one whose hash is stored and not yet expired.
 *
 * @param {import('pg').PoolClient} client transaction with the tenant set
 * @param {{ tenantId: string, graveyardId: string, runId: string, key: string | null,
 *   lock: boolean }} input
 */
async function loadKeyedRun(client, { tenantId, graveyardId, runId, key, lock }) {
  const tenant = await client.query('SELECT ai_mapping_enabled FROM tenants WHERE id = $1', [
    tenantId,
  ]);
  if (tenant.rows[0]?.ai_mapping_enabled !== true) throw unauthorized();
  const { rows } = await client.query(
    `SELECT * FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2${lock ? ' FOR UPDATE' : ''}`,
    [runId, graveyardId],
  );
  const run = rows[0];
  if (!run || run.executor !== 'agent' || !['running', 'done'].includes(run.status)) {
    throw unauthorized();
  }
  if (!(new Date(run.agent_key_expires_at).getTime() > Date.now())) throw unauthorized();
  if (!keyMatches(key, run.agent_key_hash)) throw unauthorized();
  return run;
}

/**
 * Stores the answer of one crop, merges all answers of the run, and ends the run
 * when every crop has one. Runs in the transaction of withAgentRun with the run
 * locked. An answer for a crop that already has one replaces it.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, graveyardSlug: string, run: Record<string, any>,
 *   n: number, rows: object[] }} input
 * @returns {Promise<{ crops_done: number, crops_total: number, next: number | null,
 *   finished: boolean }>}
 */
export async function storeCropAnswer(
  client,
  { tenantId, graveyardId, graveyardSlug, run, n, rows },
) {
  if (run.plan_state) {
    return storeStagedAnswer(client, { tenantId, graveyardId, graveyardSlug, run, n, rows });
  }
  // An older run that is finished takes no more answers; a retry must not finish it again.
  if (run.status === 'done') throw new HttpError(409, 'The run is finished');
  const answers = { ...run.crop_results, [String(n)]: rows };
  const results = [];
  run.crops.forEach((crop, i) => {
    if (Object.hasOwn(answers, String(i))) results.push({ crop, rows: answers[String(i)] });
  });
  const suggestions = mergeCropResults(results);
  const cropsDone = Object.keys(answers).length;
  const finished = cropsDone === run.crops.length;
  const pending = run.crops.findIndex((_crop, i) => !Object.hasOwn(answers, String(i)));
  const next = pending === -1 ? null : pending;

  if (finished) {
    // The key stays until it expires, so the agent can still read that the run is finished.
    await client.query(
      `UPDATE ai_mapping_runs
          SET crop_results = $2::jsonb, crops_done = $3, suggestions = $4::jsonb,
              status = 'done', finished_at = now(), updated_at = now()
        WHERE id = $1`,
      [run.id, JSON.stringify(answers), cropsDone, JSON.stringify(suggestions)],
    );
    await record(client, {
      tenantId,
      graveyardId,
      actorSub: run.created_by,
      action: 'ai.mapping.finish',
      target: graveyardSlug,
      after: { status: 'done', executor: 'agent', crops_done: cropsDone, cost_usd: 0 },
    });
  } else {
    await client.query(
      `UPDATE ai_mapping_runs
          SET crop_results = $2::jsonb, crops_done = $3, suggestions = $4::jsonb,
              updated_at = now()
        WHERE id = $1`,
      [run.id, JSON.stringify(answers), cropsDone, JSON.stringify(suggestions)],
    );
  }
  return { crops_done: cropsDone, crops_total: run.crops.length, next, finished };
}

/**
 * Stores one answer of a staged run (see stagedRun.js). A repeated answer for an image that
 * already has one changes nothing, so a retried submit can not move the run on twice. The
 * row is locked by the caller, and nothing here reads or renders a tile.
 */
export async function storeStagedAnswer(
  client,
  { tenantId, graveyardId, graveyardSlug, run, n, rows },
) {
  const plan = run.plan_state;
  const key = String(n);
  const crops = run.crops;
  const answered = run.crop_results ?? {};
  if (Object.hasOwn(answered, key) || n < plan.batchStart) {
    return stagedSummary({
      plan,
      crops,
      answers: answered,
      finished: run.status === 'done',
      unchanged: true,
    });
  }
  if (run.status === 'done') throw new HttpError(409, 'The run is finished');
  if (n >= crops.length) throw new HttpError(400, 'There is no image with that number.');
  const answers = { ...answered, [key]: storedRowsOf(crops[n], rows) };
  const step = advanceStaged({ plan, crops, answers });
  const cropsDone = Object.keys(answers).length;
  await client.query(
    `UPDATE ai_mapping_runs
        SET crop_results = $2::jsonb, crops_done = $3, suggestions = $4::jsonb,
            crops = $5::jsonb, crops_total = $6, plan_state = $7::jsonb,
            status = CASE WHEN $8::boolean THEN 'done' ELSE status END,
            finished_at = CASE WHEN $8::boolean THEN now() ELSE finished_at END,
            updated_at = now()
      WHERE id = $1`,
    [
      run.id,
      JSON.stringify(answers),
      cropsDone,
      JSON.stringify(step.suggestions),
      JSON.stringify(step.crops),
      step.crops.length,
      JSON.stringify(step.plan),
      step.finished,
    ],
  );
  if (step.finished) {
    await record(client, {
      tenantId,
      graveyardId,
      actorSub: run.created_by,
      action: 'ai.mapping.finish',
      target: graveyardSlug,
      after: { status: 'done', executor: 'agent', crops_done: cropsDone, cost_usd: 0 },
    });
  }
  return stagedSummary({
    plan: step.plan,
    crops: step.crops,
    answers,
    finished: step.finished,
  });
}

/**
 * Makes an agent run for an area of a graveyard: the area is planned as for a server run,
 * and the run stores only the hash of its key. Inside the tenant transaction, after the
 * switch check. The caller makes the key and the expiry, and returns the key once.
 * `via` is recorded in the audit when given (for example 'mcp').
 *
 * @param {import('pg').PoolClient} client
 * @param {{
 *   tenantId: string,
 *   graveyard: { id: string, slug: string },
 *   actorSub: string,
 *   source: { kind: string, id: string },
 *   rect: { x: number, y: number, width: number, height: number },
 *   knownRows: unknown[],
 *   keyHash: string,
 *   expiresAt: Date,
 *   cropPx: number,
 *   cropOverlapPx: number,
 *   prices: { input: number, output: number },
 *   via?: string,
 *   byAgent?: boolean,
 *   maxCrops?: number,
 *   clip?: number[][][],
 *   keepCrop?: (crop: { x: number, y: number, width: number, height: number }) => boolean,
 * }} input
 * @returns {Promise<{ row: any }>}
 */
export async function createAgentRun(client, input) {
  const { tenantId, graveyard, actorSub, source, rect, knownRows, keyHash, expiresAt, via } = input;
  const maxCrops = input.maxCrops ?? MAX_AGENT_CROPS;
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [tenantId]);
  await expireStaleRuns(client, { tenantId });
  // A staged run starts with its find images only; the others follow from the answers.
  const staged = input.staged ?? null;
  let planRect = rect;
  let planned;
  if (staged) {
    planned = findCrops(rect, staged.picture);
    // The find images alone must leave at least half the budget for the rows that follow.
    if (planned.length > Math.floor(maxCrops / 2)) {
      throw new HttpError(422, 'The area is too large for one agent run', {
        details: { reason: 'too_many_crops', crops: planned.length, max_crops: maxCrops },
      });
    }
  } else {
    const { plan } = await loadPlan(client, {
      graveyardId: graveyard.id,
      source,
      rect,
      cropPx: input.cropPx,
      cropOverlapPx: input.cropOverlapPx,
      prices: input.prices,
    });
    planRect = plan.rect;
    // A run of one section leaves out the images that show nothing of it.
    planned = input.keepCrop ? plan.crops.filter(input.keepCrop) : plan.crops;
  }
  if (planned.length > maxCrops) {
    throw new HttpError(422, 'The area has too many crops for one agent run', {
      details: {
        reason: 'too_many_crops',
        crops: planned.length,
        max_crops: maxCrops,
      },
    });
  }
  const crops = planned.map(({ x, y, width, height, scale, kind }) => ({
    x,
    y,
    width,
    height,
    ...(scale === undefined ? {} : { scale }),
    ...(kind ? { kind } : {}),
  }));
  const planState = staged
    ? {
        stage: 'find',
        batchStart: 0,
        roundsByRow: [],
        picture: staged.picture,
        section: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        inkCells: staged.inkCells,
        maxCrops,
        budgetHit: false,
      }
    : null;
  let inserted;
  try {
    inserted = await client.query(
      `INSERT INTO ai_mapping_runs
         (tenant_id, graveyard_id, created_by, status, source_kind, source_id, rect,
          executor, model, effort, prompt_version, crop_px, crop_overlap_px, crops_total,
          estimated_usd, reserved_usd, cost_usd, crops, known_rows,
          agent_key_hash, agent_key_expires_at, plan_state)
       VALUES ($1, $2, $3, 'running', $4, $5, $6::jsonb,
          'agent', 'agent', NULL, $7, $8, $9, $10, 0, 0, 0, $11::jsonb, $12::jsonb,
          $13, $14, $15::jsonb)
       RETURNING *`,
      [
        tenantId,
        graveyard.id,
        actorSub,
        source.kind,
        source.id,
        // The section's outlines travel with the area, to hide what is outside them.
        JSON.stringify(input.clip ? { ...planRect, clip: input.clip } : planRect),
        PROMPT_VERSION,
        input.cropPx,
        input.cropOverlapPx,
        crops.length,
        JSON.stringify(crops),
        JSON.stringify(knownRows ?? []),
        keyHash,
        expiresAt,
        planState ? JSON.stringify(planState) : null,
      ],
    );
  } catch (err) {
    if (err && err.code === '23505') {
      throw new HttpError(409, 'A run is already active for this graveyard');
    }
    throw err;
  }
  const row = inserted.rows[0];
  await auditRun(client, {
    tenantId,
    graveyardId: graveyard.id,
    actorSub,
    action: 'ai.mapping.start',
    target: graveyard.slug,
    after: {
      executor: 'agent',
      crops: crops.length,
      model: 'agent',
      ...(via ? { via } : {}),
      ...(input.byAgent ? { agent: true } : {}),
    },
  });
  return { row };
}

/** The one refusal of a run that the caller may not use over MCP. */
export const RUN_NOT_FOUND_MESSAGE = 'Run not found, ended or expired.';

/**
 * Runs fn in a transaction with an agent run that the signed-in caller started: the run
 * of this graveyard, made by `sub`, running (or done with `allowFinished`) and not
 * expired. A run of someone else is refused like a missing one. The tenant's AI switch is
 * checked first, in the same transaction. No key is involved: the caller is signed in.
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {{ tenantId: string, graveyardId: string, runId: string, sub: string,
 *   lock?: boolean, allowFinished?: boolean }} input
 * @param {(client: import('pg').PoolClient, ctx: AgentCtx) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withOwnAgentRun(
  pool,
  { tenantId, graveyardId, runId, sub, lock = false, allowFinished = false },
  fn,
) {
  const notFound = () => new HttpError(404, RUN_NOT_FOUND_MESSAGE);
  if (typeof runId !== 'string' || !UUID.test(runId)) throw notFound();
  return withTenant(pool, tenantId, async (client) => {
    await requireAiSwitch(client, tenantId);
    const { rows } = await client.query(
      `SELECT * FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2${lock ? ' FOR UPDATE' : ''}`,
      [runId, graveyardId],
    );
    const run = rows[0];
    const open = run?.status === 'running' || (allowFinished && run?.status === 'done');
    if (
      !open ||
      run.executor !== 'agent' ||
      run.created_by !== sub ||
      !(new Date(run.agent_key_expires_at).getTime() > Date.now())
    ) {
      throw notFound();
    }
    return fn(client, { tenantId, graveyardId, run });
  });
}

/** The refusal of a tenant that has not switched AI mapping on. */
export const AI_OFF_MESSAGE = 'AI mapping is not switched on for this parish.';

/**
 * Throws 403 unless the tenant has AI mapping on. Inside the tenant transaction.
 *
 * @param {import('pg').PoolClient} client
 * @param {string} tenantId
 */
export async function requireAiSwitch(client, tenantId) {
  const { rows } = await client.query('SELECT ai_mapping_enabled FROM tenants WHERE id = $1', [
    tenantId,
  ]);
  if (rows[0]?.ai_mapping_enabled !== true) throw new HttpError(403, AI_OFF_MESSAGE);
}
