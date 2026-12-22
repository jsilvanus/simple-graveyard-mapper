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
import { keyMatches } from './agent.js';
import { mergeCropResults } from './merge.js';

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
