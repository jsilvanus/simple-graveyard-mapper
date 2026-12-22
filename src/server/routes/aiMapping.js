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
import {
  AGENT_KEY_TTL_MS,
  MAX_AGENT_CROPS,
  hashAgentKey,
  knownRowsSchema,
  newAgentKey,
} from '../ai/agent.js';
import {
  cancelRunHere,
  auditRun,
  ceil4,
  checkLimits,
  createRunner,
  expireStaleRuns,
  loadPlan,
  monthSpentUsd,
  runView,
} from '../ai/runs.js';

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
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [tenantId]);
        await expireStaleRuns(client, { tenantId });
        const { plan } = await loadPlan(client, {
          graveyardId: req.graveyard.id,
          source: body.source,
          rect: body.rect,
          cropPx: config.ai.cropPx,
          cropOverlapPx: config.ai.cropOverlapPx,
          prices: prices ?? { input: 0, output: 0 },
        });
        if (plan.crops.length > MAX_AGENT_CROPS) {
          throw new HttpError(422, 'The area has too many crops for one agent run', {
            details: {
              reason: 'too_many_crops',
              crops: plan.crops.length,
              max_crops: MAX_AGENT_CROPS,
            },
          });
        }
        const crops = plan.crops.map(({ x, y, width, height }) => ({ x, y, width, height }));
        let inserted;
        try {
          inserted = await client.query(
            `INSERT INTO ai_mapping_runs
               (tenant_id, graveyard_id, created_by, status, source_kind, source_id, rect,
                executor, model, effort, prompt_version, crop_px, crop_overlap_px, crops_total,
                estimated_usd, reserved_usd, cost_usd, crops, known_rows,
                agent_key_hash, agent_key_expires_at)
             VALUES ($1, $2, $3, 'running', $4, $5, $6::jsonb,
                'agent', 'agent', NULL, $7, $8, $9, $10, 0, 0, 0, $11::jsonb, $12::jsonb,
                $13, $14)
             RETURNING *`,
            [
              tenantId,
              req.graveyard.id,
              req.user.sub,
              body.source.kind,
              body.source.id,
              JSON.stringify(plan.rect),
              PROMPT_VERSION,
              config.ai.cropPx,
              config.ai.cropOverlapPx,
              crops.length,
              JSON.stringify(crops),
              JSON.stringify(body.known_rows ?? []),
              hashAgentKey(key),
              expiresAt,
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
          after: { executor: 'agent', crops: crops.length, model: 'agent' },
        });
        return { row };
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

  router.post(
    `${base}/runs/:id/cancel`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `UPDATE ai_mapping_runs
              SET status = 'cancelled', finished_at = now(), updated_at = now(),
                  agent_key_hash = NULL, agent_key_expires_at = NULL
            WHERE id = $1 AND graveyard_id = $2 AND status = 'running'
            RETURNING *`,
          [id, req.graveyard.id],
        );
        if (!rows[0]) {
          const exists = await client.query(
            'SELECT 1 FROM ai_mapping_runs WHERE id = $1 AND graveyard_id = $2',
            [id, req.graveyard.id],
          );
          if (exists.rowCount === 0) throw new HttpError(404, 'Run not found');
          throw new HttpError(409, 'The run is not running');
        }
        await auditRun(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'ai.mapping.finish',
          target: req.graveyard.slug,
          after: {
            status: 'cancelled',
            crops_done: rows[0].crops_done,
            cost_usd: Number(rows[0].cost_usd),
          },
        });
        return rows[0];
      });
      cancelRunHere(id);
      res.json({ run: runView(row) });
    }),
  );

  return router;
}
