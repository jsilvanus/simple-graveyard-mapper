/**
 * AI grave mapping API, mounted in the admin router next to the map router. Every
 * route needs the map right on the graveyard. The estimate and the server create
 * need the tenant's switch on and a key on the server (403 and 503 otherwise). An
 * agent run needs only the switch: no key on the server is used for it.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { requireRight } from '../auth/middleware.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import { listedPrice } from '../ai/prices.js';
import { PROMPT_VERSION } from '../ai/prompt.js';
import { agentInstructions } from '../ai/agentInstructions.js';
import { AGENT_KEY_TTL_MS, hashAgentKey, knownRowsSchema, newAgentKey } from '../ai/agent.js';
import {
  cancelRunHere,
  auditRun,
  cancelRunRecord,
  ceil4,
  checkLimits,
  createRunner,
  expireStaleRuns,
  loadPlan,
  monthSpentUsd,
  runView,
} from '../ai/runs.js';
import { createAgentRun } from '../ai/agentRuns.js';
import {
  BACKGROUND_MISSING,
  BackgroundMissingError,
  loadSource,
  planCrops,
  renderCrop,
} from '../ai/crops.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Estimated cost may differ from the one the user saw by this much. */
const CONFIRM_TOLERANCE_USD = 0.01;

const sourceSchema = z.object({
  kind: z.enum(['tileset', 'asset']),
  id: z.string().regex(UUID, 'must be a UUID'),
});
const rectSchema = z.object({
  x: z.number().int().min(0).max(200_000),
  y: z.number().int().min(0).max(200_000),
  width: z.number().int().min(1).max(200_000),
  height: z.number().int().min(1).max(200_000),
});
const planSchema = z.object({ source: sourceSchema, rect: rectSchema });
const createSchema = planSchema.extend({
  confirmed_usd: z.number().min(0).max(1000).optional(),
});
const agentCreateSchema = planSchema.extend({ known_rows: knownRowsSchema.optional() }).strict();
/** The agent's JSON body may carry the known rows of a large area: 1 MB, this route only. */
export const AGENT_CREATE_BODY_LIMIT = '1mb';

/**
 * @template T
 * @param {z.ZodType<T>} schema
 * @param {unknown} body
 * @returns {T}
 */
function parseBody(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'} ${issue.message}`)
      .join('; ');
    throw new HttpError(400, message);
  }
  return result.data;
}

/** @param {string | undefined} value @returns {string} the value, or 404 when not a UUID */
function uuidParam(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(404, 'Run not found');
  return value;
}

/**
 * What the admin page and the settings show about the service. Never the key.
 *
 * @param {{ config: { ai: { model: string, maxRunUsd: number, monthlyUsd: number } },
 *   reader?: unknown }} input
 */
export function aiMappingInfo({ config, reader }) {
  return {
    available: Boolean(reader),
    provider: 'Anthropic',
    model: config.ai.model,
    max_run_usd: config.ai.maxRunUsd,
    monthly_usd: config.ai.monthlyUsd,
  };
}

/**
 * @param {{
 *   config: ReturnType<typeof import('../config.js').loadConfig>,
 *   pool: import('pg').Pool,
 *   storage: { get: (key: string) => Promise<{ body: Buffer } | null> },
 *   reader?: { readRows: (input: object) => Promise<any> },
 *   logger?: { warn?: Function, error?: Function },
 * }} deps
 * @returns {import('express').Router}
 */
export function createAiMappingRouter({ config, pool, storage, reader, logger }) {
  const router = Router();
  const base = '/t/:tenant/g/:graveyard/ai-mapping';
  const mapRight = requireRight(pool, 'map', { graveyardParam: 'graveyard' });
  const startRun = createRunner({ pool, storage, reader, logger });
  const prices = config.ai.prices ?? listedPrice(config.ai.model);

  /** Runs a handler and forwards its error. */
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

  /** Refuses for a tenant that has not switched the tool on (403). Inside the tenant transaction. */
  async function gateSwitch(client, tenantId) {
    const { rows } = await client.query('SELECT ai_mapping_enabled FROM tenants WHERE id = $1', [
      tenantId,
    ]);
    if (rows[0]?.ai_mapping_enabled !== true) {
      throw new HttpError(403, 'AI mapping is not enabled for this parish');
    }
  }

  /** Refuses for a server without a key (503), on top of the switch. Inside the tenant transaction. */
  async function gate(client, tenantId) {
    await gateSwitch(client, tenantId);
    if (!reader || !prices) {
      throw new HttpError(503, 'AI mapping has not been set up on this server');
    }
  }

  /** The agent's text for a run and its key: the address, the key and when the key ends. */
  function agentText(req, runId, key, expiresAt) {
    return agentInstructions({
      baseUrl: config.baseUrl,
      tenant: req.tenant.slug,
      graveyard: req.graveyard.slug,
      runId,
      key,
      expiresAt,
    });
  }

  /** The limits the plan has for this tenant, in one transaction with the plan. */
  async function planFor(client, req, body) {
    const tenantId = req.tenant.id;
    const { source, plan } = await loadPlan(client, {
      graveyardId: req.graveyard.id,
      source: body.source,
      rect: body.rect,
      cropPx: config.ai.cropPx,
      cropOverlapPx: config.ai.cropOverlapPx,
      prices,
    });
    const spentUsd = await monthSpentUsd(client, { tenantId });
    const limits = checkLimits({
      plan,
      maxRunUsd: config.ai.maxRunUsd,
      monthlyUsd: config.ai.monthlyUsd,
      monthSpentUsd: spentUsd,
    });
    return { source, plan, limits };
  }

  router.get(
    base,
    mapRight,
    handle(async (req, res) => {
      const body = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          'SELECT ai_mapping_enabled FROM tenants WHERE id = $1',
          [req.tenant.id],
        );
        await expireStaleRuns(client, { tenantId: req.tenant.id });
        const spent = await monthSpentUsd(client, { tenantId: req.tenant.id });
        const active = await client.query(
          `SELECT id FROM ai_mapping_runs WHERE graveyard_id = $1 AND status = 'running' LIMIT 1`,
          [req.graveyard.id],
        );
        // Ended runs of the last 30 days that have suggestions, newest first.
        const recent = await client.query(
          `SELECT id, executor, status, created_at, source_kind, source_id,
                  jsonb_array_length(suggestions) AS suggestions
             FROM ai_mapping_runs
            WHERE graveyard_id = $1 AND status <> 'running'
              AND created_at >= now() - interval '30 days' AND suggestions <> '[]'::jsonb
            ORDER BY created_at DESC
            LIMIT 10`,
          [req.graveyard.id],
        );
        return {
          enabled: rows[0]?.ai_mapping_enabled === true,
          month_spent_usd: spent,
          active_run_id: active.rows[0]?.id ?? null,
          recent_runs: recent.rows.map((row) => ({
            id: row.id,
            executor: row.executor,
            status: row.status,
            created_at: row.created_at,
            suggestions: Number(row.suggestions),
            source: { kind: row.source_kind, id: row.source_id },
          })),
        };
      });
      // Agent runs need only the switch, so `agent` follows the switch.
      res.json({ ...aiMappingInfo({ config, reader }), ...body, agent: body.enabled });
    }),
  );

  router.post(
    `${base}/estimate`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(planSchema, req.body);
      const { plan, limits } = await withTenant(pool, req.tenant.id, async (client) => {
        await gate(client, req.tenant.id);
        await expireStaleRuns(client, { tenantId: req.tenant.id });
        const { plan: planned, limits: checked } = await planFor(client, req, body);
        return { plan: planned, limits: checked };
      });
      res.json({
        crops: plan.crops.length,
        estimated_usd: limits.estimatedUsd,
        highest_usd: limits.highestUsd,
        max_run_usd: config.ai.maxRunUsd,
        month_left_usd: limits.monthLeftUsd,
        allowed: limits.allowed,
        reason: limits.reason,
      });
    }),
  );

  router.post(
    `${base}/runs`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(createSchema, req.body);
      const tenantId = req.tenant.id;
      const started = await withTenant(pool, tenantId, async (client) => {
        await gate(client, tenantId);
        // Serialises the limit checks of one tenant: two creates cannot both see the same room.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [tenantId]);
        await expireStaleRuns(client, { tenantId });
        const { source, plan, limits } = await planFor(client, req, body);

        if (
          body.confirmed_usd !== undefined &&
          limits.estimatedUsd > body.confirmed_usd + CONFIRM_TOLERANCE_USD
        ) {
          throw new HttpError(409, 'The estimate has changed. Check it again before starting.', {
            details: { estimated_usd: limits.estimatedUsd },
          });
        }
        if (!limits.allowed) {
          throw new HttpError(422, 'The run is not allowed by the limits', {
            details: {
              reason: limits.reason,
              estimated_usd: limits.estimatedUsd,
              month_left_usd: limits.monthLeftUsd,
              max_run_usd: config.ai.maxRunUsd,
            },
          });
        }

        let inserted;
        try {
          inserted = await client.query(
            `INSERT INTO ai_mapping_runs
               (tenant_id, graveyard_id, created_by, status, source_kind, source_id, rect,
                model, effort, prompt_version, crop_px, crop_overlap_px, crops_total,
                estimated_usd, reserved_usd)
             VALUES ($1, $2, $3, 'running', $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14)
             RETURNING *`,
            [
              tenantId,
              req.graveyard.id,
              req.user.sub,
              body.source.kind,
              body.source.id,
              JSON.stringify(plan.rect),
              config.ai.model,
              config.ai.effort,
              PROMPT_VERSION,
              config.ai.cropPx,
              config.ai.cropOverlapPx,
              plan.crops.length,
              limits.estimatedUsd,
              ceil4(limits.reservedUsd),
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
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'ai.mapping.start',
          target: req.graveyard.slug,
          after: {
            crops: plan.crops.length,
            estimated_usd: limits.estimatedUsd,
            model: config.ai.model,
          },
        });
        return { row, source, plan };
      });

      // The run goes on after the response; no transaction is open now.
      startRun({
        runId: started.row.id,
        tenantId,
        graveyardId: req.graveyard.id,
        graveyardSlug: req.graveyard.slug,
        actorSub: req.user.sub,
        source: started.source,
        plan: started.plan,
        maxRunUsd: config.ai.maxRunUsd,
        prices,
      });
      res.status(201).json({ run: runView(started.row) });
    }),
  );

  /**
   * An agent run: the area is planned as for a server run, and the text with its key
   * is returned once. No server key is needed; the costs are 0.
   */
  router.post(
    `${base}/agent-runs`,
    mapRight,
    express.json({ limit: AGENT_CREATE_BODY_LIMIT }),
    handle(async (req, res) => {
      const body = parseBody(agentCreateSchema, req.body);
      const tenantId = req.tenant.id;
      const key = newAgentKey();
      const expiresAt = new Date(Date.now() + AGENT_KEY_TTL_MS);
      const started = await withTenant(pool, tenantId, async (client) => {
        await gateSwitch(client, tenantId);
        return createAgentRun(client, {
          tenantId,
          graveyard: req.graveyard,
          actorSub: req.user.sub,
          source: body.source,
          rect: body.rect,
          knownRows: body.known_rows ?? [],
          keyHash: hashAgentKey(key),
          expiresAt,
          cropPx: config.ai.cropPx,
          cropOverlapPx: config.ai.cropOverlapPx,
          prices: prices ?? { input: 0, output: 0 },
        });
      });

      res.set('Cache-Control', 'no-store');
      res.status(201).json({
        run: runView(started.row),
        agent: {
          instructions: agentText(req, started.row.id, key, expiresAt),
          expires_at: expiresAt,
        },
      });
    }),
  );

  /** A new key and a new text for a running agent run. The old key stops working. */
  router.post(
    `${base}/runs/:id/agent-key`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const key = newAgentKey();
      const expiresAt = new Date(Date.now() + AGENT_KEY_TTL_MS);
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        await gateSwitch(client, req.tenant.id);
        const { rows } = await client.query(
          `UPDATE ai_mapping_runs
              SET agent_key_hash = $3, agent_key_expires_at = $4, updated_at = now()
            WHERE id = $1 AND graveyard_id = $2 AND executor = 'agent' AND status = 'running'
            RETURNING *`,
          [id, req.graveyard.id, hashAgentKey(key), expiresAt],
        );
        if (!rows[0]) {
          const exists = await client.query(
            'SELECT executor FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2',
            [id, req.graveyard.id],
          );
          if (exists.rowCount === 0) throw new HttpError(404, 'Run not found');
          throw new HttpError(409, 'The run is not a running agent run');
        }
        await auditRun(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'ai.mapping.agent_key',
          target: req.graveyard.slug,
          after: { executor: 'agent' },
        });
        return rows[0];
      });
      res.set('Cache-Control', 'no-store');
      res.json({
        run: runView(row),
        agent: { instructions: agentText(req, row.id, key, expiresAt), expires_at: expiresAt },
      });
    }),
  );

  router.get(
    `${base}/runs/:id`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        await expireStaleRuns(client, { tenantId: req.tenant.id });
        const { rows } = await client.query(
          'SELECT * FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2',
          [id, req.graveyard.id],
        );
        return rows[0] ?? null;
      });
      if (!row) throw new HttpError(404, 'Run not found');
      res.json({ run: runView(row) });
    }),
  );

  /**
   * Decisions on a run's suggestions: { [suggestionId]: 'accepted' | 'rejected' }. An id that is
   * not in the map is undecided. Kept with the run, so a reload does not lose them.
   */
  router.get(
    `${base}/runs/:id/decisions`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          'SELECT decisions FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2',
          [id, req.graveyard.id],
        );
        return rows[0] ?? null;
      });
      if (!row) throw new HttpError(404, 'Run not found');
      res.json({ decisions: row.decisions ?? {} });
    }),
  );

  router.put(
    `${base}/runs/:id/decisions`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const body = req.body ?? {};
      const changes = body.decisions;
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
        throw new HttpError(400, 'decisions must be an object');
      }
      const entries = Object.entries(changes);
      for (const [key, value] of entries) {
        // Suggestion ids are r1, r2, ... (merge.js); anything else is not a suggestion of a run.
        if (!/^r\d{1,6}$/.test(key)) throw new HttpError(400, 'Unknown suggestion id');
        if (value !== 'accepted' && value !== 'rejected' && value !== null) {
          throw new HttpError(400, 'Decision must be accepted, rejected or null');
        }
      }
      const decisions = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `UPDATE ai_mapping_runs
              SET decisions = (
                SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM (
                  SELECT key AS k, value AS v FROM jsonb_each(decisions)
                  WHERE NOT (key = ANY($3::text[]))
                  UNION ALL
                  SELECT key, to_jsonb(value) FROM jsonb_each($4::jsonb) WHERE value <> 'null'::jsonb
                ) merged
              )
            WHERE id = $1 AND graveyard_id = $2 AND status <> 'running'
            RETURNING decisions`,
          [
            id,
            req.graveyard.id,
            entries.map(([key]) => key),
            JSON.stringify(Object.fromEntries(entries)),
          ],
        );
        return rows[0] ?? null;
      });
      if (!decisions) {
        // Suggestion ids are renumbered while a run runs, so no decision is kept then.
        const state = await withTenant(pool, req.tenant.id, (client) =>
          client.query('SELECT status FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2', [
            id,
            req.graveyard.id,
          ]),
        );
        if (state.rows[0]?.status === 'running') {
          throw new HttpError(409, 'Decisions can be made when the run has ended');
        }
        throw new HttpError(404, 'Run not found');
      }
      res.json({ decisions: decisions.decisions });
    }),
  );

  /**
   * The crop plan of a run. An agent run stores its crops; a server run does not (the schema
   * allows crops only for agent runs), so its plan is planned again from its rect and crop
   * settings, exactly as the runner planned it.
   */
  function cropPlanOf(row) {
    if (Array.isArray(row.crops)) return row.crops;
    // The stored rect is already clamped to the background, as planRun stored it.
    return planCrops(row.rect, { cropPx: row.crop_px, overlapPx: row.crop_overlap_px });
  }

  /**
   * The crops of a run for the zoomed review: each crop's place in the background, whether the
   * model answered it, and its rows in the crop's own pixels. `stored` is false for a server run
   * made before per-crop rows were kept, so its crops have no rows to show.
   */
  router.get(
    `${base}/runs/:id/crops`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `SELECT id, status, crops, crop_results, rect, source_kind, source_id,
                  crop_px, crop_overlap_px
             FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2`,
          [id, req.graveyard.id],
        );
        if (!rows[0]) return null;
        return {
          status: rows[0].status,
          crop_results: rows[0].crop_results,
          crops: cropPlanOf(rows[0]),
        };
      });
      if (!row) throw new HttpError(404, 'Run not found');
      const answers = row.crop_results ?? {};
      res.json({
        status: row.status,
        stored: Object.keys(answers).length > 0,
        crops: row.crops.map((crop, n) => {
          const answered = Object.hasOwn(answers, String(n));
          // A find image of a staged run only says where the rows are: its marks are rough,
          // so they are counted, not drawn as rows.
          if (crop.kind === 'find') {
            return {
              n,
              x: crop.x,
              y: crop.y,
              width: crop.width,
              height: crop.height,
              state: answered ? 'find' : 'open',
              found: answered ? answers[String(n)].length : 0,
              rows: [],
            };
          }
          return {
            n,
            x: crop.x,
            y: crop.y,
            width: crop.width,
            height: crop.height,
            state: answered ? (answers[String(n)].length ? 'rows' : 'none') : 'open',
            rows: answered ? answers[String(n)] : [],
          };
        }),
      });
    }),
  );

  /** One crop's image, as the model saw it (greyscale PNG). A blank crop is answered with 204. */
  router.get(
    `${base}/runs/:id/crops/:n/image`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const n = Number(req.params.n);
      const picked = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `SELECT source_kind, source_id, crops, rect, crop_px, crop_overlap_px
             FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2`,
          [id, req.graveyard.id],
        );
        const row = rows[0];
        if (!row) throw new HttpError(404, 'Run not found');
        const crops = cropPlanOf(row);
        if (!Number.isSafeInteger(n) || !crops[n]) throw new HttpError(404, 'Crop not found');
        const source = await loadSource(client, {
          graveyardId: req.graveyard.id,
          source: { kind: row.source_kind, id: row.source_id },
        });
        return { source, crop: crops[n], clip: row.rect?.clip };
      });
      let rendered;
      try {
        // An MCP run's image is whited outside its polygons, as the model saw it.
        rendered = await renderCrop({
          source: picked.source,
          crop: picked.crop,
          clip: picked.clip,
          storage,
        });
      } catch (err) {
        if (err instanceof BackgroundMissingError) {
          throw new HttpError(409, 'The map image of this crop is missing from storage', {
            details: { code: BACKGROUND_MISSING },
          });
        }
        throw err;
      }
      if (rendered.blank) {
        res.status(204).end();
        return;
      }
      res.set('Cache-Control', 'private, no-store').type('png').send(rendered.png);
    }),
  );

  router.post(
    `${base}/runs/:id/cancel`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const row = await withTenant(pool, req.tenant.id, (client) =>
        cancelRunRecord(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          graveyardSlug: req.graveyard.slug,
          runId: id,
          actorSub: req.user.sub,
        }),
      );
      cancelRunHere(id);
      res.json({ run: runView(row) });
    }),
  );

  return router;
}
