/**
 * AI mapping runs: the estimate and its limits, the database steps of a run, the
 * in-process runner that sends the crops, and the retention of suggestions.
 *
 * A run is started by the request, but the runner works after the response. No
 * database transaction is open while Claude is called.
 */
import { record } from '../audit/audit.js';
import { withPlatformAdmin } from '../auth/db.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import {
  BACKGROUND_MISSING,
  createTileCache,
  imageTokens,
  loadSource,
  planCrops,
  renderCrop,
} from './crops.js';
import { AiReaderError } from './claude.js';
import { mergeCropResults } from './merge.js';
import { costOf } from './prices.js';

/** Output tokens assumed per crop for the expected cost. An assumption, to be calibrated against real runs. */
export const EXPECTED_OUTPUT_TOKENS = 6000;
/** Output tokens of the highest possible cost per crop: the most a crop can cost. */
export const HIGHEST_OUTPUT_TOKENS = 16000;
/** Tokens added to each crop for the fixed prompt and the instructions. */
const PROMPT_TOKENS = 2000;
export const MAX_CROPS = 60;
export const MIN_RECT_PX = 100;
/** A running run not touched for this long is treated as interrupted. */
export const STALE_RUN_MS = 10 * 60 * 1000;
/** Suggestions of a run are emptied after this many days. */
export const SUGGESTION_RETENTION_DAYS = 90;
const CONCURRENCY = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Runs this process is executing, by run id. `cancelRequested` stops new crops;
 * `controller` aborts requests in flight, and is used only for failures.
 */
const ACTIVE = new Map();

/** @param {number} value rounded up to 4 decimals @returns {number} */
export const ceil4 = (value) => Math.ceil(value * 10_000 - 1e-9) / 10_000;
/** @param {number} value rounded down to 4 decimals @returns {number} */
const floor4 = (value) => Math.floor(value * 10_000 + 1e-9) / 10_000;

/**
 * Crops of a rectangle, with the cost each one may have. Pure given the source
 * size and prices.
 *
 * @param {{ source: { width: number, height: number }, rect: { x: number, y: number,
 *   width: number, height: number }, cropPx: number, cropOverlapPx: number,
 *   prices: { input: number, output: number } }} input
 */
export function planRun({ source, rect, cropPx, cropOverlapPx, prices }) {
  const clamped = clampRect(rect, source);
  const crops = planCrops(clamped, { cropPx, overlapPx: cropOverlapPx });
  const costs = crops.map((crop) => {
    const input = imageTokens(crop.width, crop.height) + PROMPT_TOKENS;
    return {
      expected: costOf(prices, { input_tokens: input, output_tokens: EXPECTED_OUTPUT_TOKENS }),
      highest: costOf(prices, { input_tokens: input, output_tokens: HIGHEST_OUTPUT_TOKENS }),
    };
  });
  return {
    rect: clamped,
    crops,
    costs,
    expectedUsd: costs.reduce((sum, c) => sum + c.expected, 0),
    highestUsd: costs.reduce((sum, c) => sum + c.highest, 0),
  };
}

/**
 * The rectangle inside the image. Negative or outside coordinates are pulled in,
 * and a side under MIN_RECT_PX is refused.
 *
 * @param {{ x: number, y: number, width: number, height: number }} rect
 * @param {{ width: number, height: number }} image
 */
export function clampRect(rect, image) {
  const x = Math.min(Math.max(rect.x, 0), image.width - 1);
  const y = Math.min(Math.max(rect.y, 0), image.height - 1);
  const width = Math.min(rect.width, image.width - x);
  const height = Math.min(rect.height, image.height - y);
  if (width < MIN_RECT_PX || height < MIN_RECT_PX) {
    throw new HttpError(400, `The area must be at least ${MIN_RECT_PX} px on each side`);
  }
  return { x, y, width, height };
}

/**
 * The limits a plan meets. A plan is refused for too many crops, for a run
 * whose expected cost is over the run limit, or when the reserved worst case
 * would pass the month's limit.
 *
 * @param {{ plan: ReturnType<typeof planRun>, maxRunUsd: number, monthlyUsd: number,
 *   monthSpentUsd: number }} input
 */
export function checkLimits({ plan, maxRunUsd, monthlyUsd, monthSpentUsd }) {
  const reservedUsd = Math.min(plan.highestUsd, maxRunUsd);
  let reason = null;
  if (plan.crops.length > MAX_CROPS) reason = 'too_many_crops';
  else if (plan.expectedUsd > maxRunUsd) reason = 'run_limit';
  else if (monthSpentUsd + reservedUsd > monthlyUsd) reason = 'month_limit';
  return {
    reason,
    allowed: reason === null,
    reservedUsd,
    estimatedUsd: ceil4(plan.expectedUsd),
    highestUsd: ceil4(plan.highestUsd),
    monthLeftUsd: floor4(Math.max(0, monthlyUsd - monthSpentUsd)),
  };
}

/**
 * Ends the running runs of the tenant that have stopped:
 * - a server run not touched for STALE_RUN_MS, unless this process is still running
 *   it. Its cost is taken as the reserved worst case.
 * - an agent run whose key has expired. It is `stopped` with its suggestions when
 *   some crop was answered, and `failed` when none was; its key is cleared.
 *
 * @param {import('pg').PoolClient} client transaction with tenant context set
 * @param {{ tenantId: string, now?: number }} input
 * @returns {Promise<number>} runs ended
 */
export async function expireStaleRuns(client, { tenantId, now = Date.now() }) {
  const { rows } = await client.query(
    `SELECT id FROM ai_mapping_runs
      WHERE tenant_id = $1 AND status = 'running' AND executor = 'server' AND updated_at < $2`,
    [tenantId, new Date(now - STALE_RUN_MS)],
  );
  const ids = rows.map((row) => row.id).filter((id) => !ACTIVE.has(id));
  let ended = 0;
  if (ids.length > 0) {
    await client.query(
      `UPDATE ai_mapping_runs
          SET status = 'failed', error_code = 'interrupted', finished_at = now(),
              updated_at = now(), cost_usd = reserved_usd
        WHERE id = ANY($1::uuid[]) AND status = 'running'`,
      [ids],
    );
    ended += ids.length;
  }
  const expired = await client.query(
    `UPDATE ai_mapping_runs
        SET status = CASE WHEN crops_done > 0 THEN 'stopped' ELSE 'failed' END,
            error_code = 'agent_expired', finished_at = now(), updated_at = now(),
            agent_key_hash = NULL, agent_key_expires_at = NULL
      WHERE tenant_id = $1 AND status = 'running' AND executor = 'agent'
        AND agent_key_expires_at < $2`,
    [tenantId, new Date(now)],
  );
  ended += expired.rowCount ?? 0;
  // A finished agent run only loses its key when the key expires.
  await client.query(
    `UPDATE ai_mapping_runs
        SET agent_key_hash = NULL, agent_key_expires_at = NULL, updated_at = now()
      WHERE tenant_id = $1 AND status = 'done' AND executor = 'agent'
        AND agent_key_expires_at < $2`,
    [tenantId, new Date(now)],
  );
  return ended;
}

/**
 * Cost of the tenant's runs in the UTC month of `now`: finished runs at their
 * cost, running ones at the higher of their cost and their reserve.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, now?: Date }} input
 * @returns {Promise<number>}
 */
export async function monthSpentUsd(client, { tenantId, now = new Date() }) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN status = 'running'
                              THEN GREATEST(cost_usd, reserved_usd)
                              ELSE cost_usd END), 0)::float8 AS spent
       FROM ai_mapping_runs
      WHERE tenant_id = $1 AND created_at >= $2`,
    [tenantId, start],
  );
  return Number(rows[0].spent);
}

/**
 * The run as the API shows it. Numeric columns come back as numbers.
 *
 * @param {Record<string, any>} row
 */
export function runView(row) {
  return {
    id: row.id,
    executor: row.executor,
    status: row.status,
    crops_total: row.crops_total,
    crops_done: row.crops_done,
    estimated_usd: Number(row.estimated_usd),
    cost_usd: Number(row.cost_usd),
    error_code: row.error_code,
    source: { kind: row.source_kind, id: row.source_id },
    rect: row.rect,
    suggestions: row.suggestions,
    created_at: row.created_at,
  };
}

/**
 * Loads the source and plans a run in the caller's transaction. Used by the
 * estimate and by the create route, so both compute the same numbers.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ graveyardId: string, source: { kind: 'tileset' | 'asset', id: string },
 *   rect: { x: number, y: number, width: number, height: number },
 *   cropPx: number, cropOverlapPx: number, prices: { input: number, output: number } }} input
 */
export async function loadPlan(
  client,
  { graveyardId, source, rect, cropPx, cropOverlapPx, prices },
) {
  const loaded = await loadSource(client, { graveyardId, source });
  const plan = planRun({
    source: loaded,
    rect,
    cropPx,
    cropOverlapPx,
    prices,
  });
  return { source: loaded, plan };
}

/**
 * Notes that a run was started or ended in the audit log. Written in the same
 * transaction as the change it records.
 */
export function auditRun(client, { tenantId, graveyardId, actorSub, action, target, after }) {
  return record(client, { tenantId, graveyardId, actorSub, action, target, after });
}

/**
 * Cancels the running AI mapping run `runId` of a graveyard. The run keeps the suggestions
 * found so far, its key stops working and the audit records the finish. Inside the tenant
 * transaction. 404 when the run is not of this graveyard, 409 when it is not running.
 *
 * @param {import('pg').PoolClient} client
 * @param {{ tenantId: string, graveyardId: string, graveyardSlug: string, runId: string, actorSub: string }} input
 */
export async function cancelRunRecord(
  client,
  { tenantId, graveyardId, graveyardSlug, runId, actorSub },
) {
  const { rows } = await client.query(
    `UPDATE ai_mapping_runs
        SET status = 'cancelled', finished_at = now(), updated_at = now(),
            agent_key_hash = NULL, agent_key_expires_at = NULL
      WHERE id = $1 AND graveyard_id = $2 AND status = 'running'
      RETURNING *`,
    [runId, graveyardId],
  );
  if (!rows[0]) {
    const exists = await client.query(
      'SELECT 1 FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2',
      [runId, graveyardId],
    );
    if (exists.rowCount === 0) throw new HttpError(404, 'Run not found');
    throw new HttpError(409, 'The run is not running');
  }
  await auditRun(client, {
    tenantId,
    graveyardId,
    actorSub,
    action: 'ai.mapping.finish',
    target: graveyardSlug,
    after: {
      status: 'cancelled',
      crops_done: rows[0].crops_done,
      cost_usd: Number(rows[0].cost_usd),
    },
  });
  return rows[0];
}

/**
 * Starts the runner. The returned function starts one run in the background and
 * returns at once. Every path ends the run, also a thrown error.
 *
 * @param {{
 *   pool: import('pg').Pool,
 *   storage: { get: (key: string) => Promise<{ body: Buffer } | null> },
 *   reader: { readRows: (input: object) => Promise<any> },
 *   logger?: { warn?: Function, error?: Function },
 * }} deps
 */
export function createRunner({ pool, storage, reader, logger }) {
  /**
   * @param {{
   *   runId: string, tenantId: string, graveyardId: string, graveyardSlug: string,
   *   actorSub: string, source: Awaited<ReturnType<typeof loadSource>>,
   *   plan: ReturnType<typeof planRun>, maxRunUsd: number, prices: { input: number, output: number },
   * }} run
   */
  return function start(run) {
    const entry = { controller: new AbortController(), cancelRequested: false };
    ACTIVE.set(run.runId, entry);
    execute(run, entry)
      .catch(() => logger?.error?.({ runId: run.runId, code: 'internal' }, 'AI mapping run failed'))
      .finally(() => ACTIVE.delete(run.runId));
  };

  /**
   * Writes one crop's outcome. A running run gets its usage, count and merged
   * suggestions. A cancelled run gets only its usage and cost, since requests
   * already sent are billed. Returns the run's status as stored: 'running',
   * 'cancelled', or null when the run is no longer either (ended elsewhere).
   */
  async function saveCrop(run, results, usage, prices) {
    const suggestions = mergeCropResults(results.filter(Boolean));
    // Each answered crop's rows, by crop number, so the zoomed view can show them.
    const answers = {};
    results.forEach((result, i) => {
      if (result) answers[String(i)] = result.rows;
    });
    return withTenant(pool, run.tenantId, async (client) => {
      const { rows } = await client.query(
        `UPDATE ai_mapping_runs
            SET crops_done = crops_done + CASE WHEN status = 'running' THEN 1 ELSE 0 END,
                input_tokens = input_tokens + $3,
                output_tokens = output_tokens + $4,
                cost_usd = CEIL((cost_usd + $5::numeric) * 10000) / 10000,
                suggestions = CASE WHEN status = 'running' THEN $6::jsonb ELSE suggestions END,
                crop_results = CASE WHEN status = 'running' THEN $7::jsonb ELSE crop_results END,
                updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status IN ('running', 'cancelled')
          RETURNING status`,
        [
          run.runId,
          run.tenantId,
          usage?.input_tokens ?? 0,
          usage?.output_tokens ?? 0,
          usage ? costOf(prices, usage) : 0,
          JSON.stringify(suggestions),
          JSON.stringify(answers),
        ],
      );
      return rows[0]?.status ?? null;
    });
  }

  /** Ends the run with a status, and audits the end in the same transaction. */
  async function finish(run, status, errorCode) {
    await withTenant(pool, run.tenantId, async (client) => {
      const { rows } = await client.query(
        `UPDATE ai_mapping_runs
            SET status = $3, error_code = $4, finished_at = now(), updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status = 'running'
          RETURNING crops_done, cost_usd`,
        [run.runId, run.tenantId, status, errorCode],
      );
      if (!rows[0]) return;
      await auditRun(client, {
        tenantId: run.tenantId,
        graveyardId: run.graveyardId,
        actorSub: run.actorSub,
        action: 'ai.mapping.finish',
        target: run.graveyardSlug,
        after: { status, crops_done: rows[0].crops_done, cost_usd: Number(rows[0].cost_usd) },
      });
    });
  }

  async function execute(run, entry) {
    const { controller } = entry;
    const { plan, source, maxRunUsd, prices } = run;
    /** Per crop, in crop order: the crop and its rows, or null when it gave none. */
    const results = new Array(plan.crops.length).fill(null);
    const inFlight = new Map();
    const tiles = createTileCache();
    let next = 0;
    let spent = 0;
    let ok = 0;
    let lastCode = null;
    /** Why sending stopped: a run status, or null when the run was cancelled elsewhere. */
    let stop = null;
    /** Writes of one run go one after another, so an older state never lands last. */
    let writes = Promise.resolve();
    let writeFailed = false;

    const save = (usage) => {
      writes = writes.then(async () => {
        if (writeFailed) return;
        try {
          const status = await saveCrop(run, results, usage, prices);
          if (status === 'cancelled') {
            entry.cancelRequested = true;
          } else if (status === null) {
            // Ended elsewhere (for example as stale): stop without writing the run again.
            stop ??= { status: null, errorCode: null };
            controller.abort();
          }
        } catch {
          writeFailed = true;
          stop ??= { status: 'failed', errorCode: 'write' };
          controller.abort();
        }
      });
      return writes;
    };

    const sumInFlight = () => [...inFlight.values()].reduce((sum, v) => sum + v, 0);

    async function worker() {
      while (!stop && !controller.signal.aborted && !entry.cancelRequested) {
        const i = next;
        if (i >= plan.crops.length) return;
        next += 1;
        const crop = plan.crops[i];
        const highest = plan.costs[i].highest;

        let rendered;
        try {
          rendered = await renderCrop({ source, crop, storage, tiles });
        } catch (err) {
          // A map image is missing from storage: the run stops, and nothing is sent or booked for it.
          if (err?.code === BACKGROUND_MISSING) {
            stop ??= { status: 'failed', errorCode: BACKGROUND_MISSING };
            controller.abort();
            return;
          }
          lastCode = 'render';
          await save(null);
          continue;
        }
        // Cancelled while rendering: this crop is not sent, and nothing is written for it.
        if (entry.cancelRequested) return;
        if (rendered.blank) {
          results[i] = { crop, rows: [] };
          ok += 1;
          await save(null);
          continue;
        }

        // Limit before sending: the money spent, plus the worst case of every crop in flight.
        if (spent + sumInFlight() + highest > maxRunUsd) {
          stop = { status: 'stopped', errorCode: 'run_limit' };
          return;
        }

        inFlight.set(i, highest);
        let answer;
        try {
          answer = await reader.readRows({
            png: rendered.png,
            width: crop.width,
            height: crop.height,
            signal: controller.signal,
          });
        } catch (err) {
          inFlight.delete(i);
          if (controller.signal.aborted) return;
          const code = err instanceof AiReaderError ? err.code : 'unavailable';
          lastCode = code;
          if (code === 'auth' || code === 'rejected') {
            stop = { status: 'failed', errorCode: code };
            controller.abort();
            return;
          }
          await save(null);
          continue;
        }
        inFlight.delete(i);

        spent += costOf(prices, answer.usage);
        if (answer.problem) {
          lastCode = answer.problem;
          await save(answer.usage);
          continue;
        }
        results[i] = { crop, rows: answer.rows };
        ok += 1;
        await save(answer.usage);
      }
    }

    try {
      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      await writes;
    } catch {
      stop ??= { status: 'failed', errorCode: 'internal' };
    }

    // Ended elsewhere: the one that ended it has already audited it.
    if (stop?.status === null) return;
    if (stop) return finish(run, stop.status, stop.errorCode);
    if (controller.signal.aborted) return;
    // Cancelled: the canceller has already ended and audited the run, and the
    // requests in flight have now been counted.
    if (entry.cancelRequested) return;
    if (ok === 0) return finish(run, 'failed', lastCode ?? 'unavailable');
    return finish(run, 'done', null);
  }
}

/**
 * Clears the suggestions of runs older than the retention period, with the answers
 * an agent run keeps (crop results and known rows). The runs and their costs stay,
 * so the monthly limit still counts them.
 *
 * @param {import('pg').Pool} pool
 * @param {{ now?: Date, days?: number }} [options]
 * @returns {Promise<number>} runs whose suggestions were cleared
 */
export async function clearOldAiSuggestions(
  pool,
  { now = new Date(), days = SUGGESTION_RETENTION_DAYS } = {},
) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const { rows: tenants } = await withPlatformAdmin(pool, (client) =>
    client.query('SELECT id FROM tenants ORDER BY slug'),
  );
  let cleared = 0;
  for (const tenant of tenants) {
    cleared += await withTenant(pool, tenant.id, async (client) => {
      const result = await client.query(
        `UPDATE ai_mapping_runs
            SET suggestions = '[]'::jsonb, crop_results = '{}'::jsonb, known_rows = '[]'::jsonb, decisions = '{}'::jsonb
          WHERE created_at < $1
            AND (suggestions <> '[]'::jsonb OR crop_results <> '{}'::jsonb
              OR known_rows <> '[]'::jsonb)`,
        [cutoff],
      );
      return result.rowCount ?? 0;
    });
  }
  return cleared;
}

/**
 * Cancels a run this process is executing. No new crop is sent; requests already
 * sent are not aborted, so their cost is counted. @returns {boolean} whether one was running here
 */
export function cancelRunHere(runId) {
  const entry = ACTIVE.get(runId);
  if (!entry) return false;
  entry.cancelRequested = true;
  return true;
}

/** @returns {number} runs this process is executing (for tests) */
export function activeRunCount() {
  return ACTIVE.size;
}
