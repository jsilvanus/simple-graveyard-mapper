/**
 * The agent's routes: one run, its crops, their known rows and the answers. Bearer
 * key only: no cookie is read, no CORS, and every response is no-store. Mounted
 * before the session middleware, so a cookie never reaches these handlers.
 */
import express, { Router } from 'express';
import { rateLimit } from '../middleware/rateLimit.js';
import { HttpError } from '../middleware/errors.js';
import { BACKGROUND_MISSING, BackgroundMissingError, loadSource, renderCrop } from '../ai/crops.js';
import { bearerKey, knownRowsForCrop, progressOf } from '../ai/agent.js';
import { answerSchema, checkRows } from '../ai/prompt.js';
import { storeCropAnswer, withAgentRun } from '../ai/agentRuns.js';

const BASE = '/api/agent/t/:tenant/g/:graveyard/runs/:id';
/** 120 requests a minute per address, for every agent route. */
export const AGENT_RATE_LIMIT = { capacity: 120, windowMs: 60_000 };

/**
 * @param {{ pool: import('pg').Pool, storage: { get: (key: string) => Promise<any> } }} deps
 * @returns {import('express').Router}
 */
export function createAgentRouter({ pool, storage }) {
  const router = Router();
  router.use('/api/agent', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use('/api/agent', rateLimit(AGENT_RATE_LIMIT));

  /** The address of the run and the key from the bearer header. The key is never logged. */
  const addressOf = (req) => ({
    tenantSlug: req.params.tenant,
    graveyardSlug: req.params.graveyard,
    runId: req.params.id,
    key: bearerKey(req.get('authorization')),
  });

  /** Runs a handler and forwards its error. */
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

  /** The crop number of the run, or 404. Only called after the key has been checked. */
  function cropOf(run, value) {
    const n = /^\d+$/.test(value ?? '') ? Number(value) : NaN;
    if (!Number.isSafeInteger(n) || n < 0 || n >= run.crops.length) {
      throw new HttpError(404, 'Crop not found');
    }
    return { n, crop: run.crops[n] };
  }

  router.get(
    BASE,
    handle(async (req, res) => {
      const progress = await withAgentRun(
        pool,
        { ...addressOf(req), allowFinished: true },
        async (_client, { run }) => progressOf(run),
      );
      res.json(progress);
    }),
  );

  router.get(
    `${BASE}/crops/:n`,
    handle(async (req, res) => {
      const picked = await withAgentRun(pool, addressOf(req), async (client, ctx) => {
        const { n, crop } = cropOf(ctx.run, req.params.n);
        const source = await loadSource(client, {
          graveyardId: ctx.graveyardId,
          source: { kind: ctx.run.source_kind, id: ctx.run.source_id },
        });
        return { n, crop, source };
      });
      // Rendering reads stored tiles, so it runs outside any transaction. A crop whose map
      // image is missing is not recorded: the run stays open, and the agent stops and says so.
      let rendered;
      try {
        rendered = await renderCrop({ source: picked.source, crop: picked.crop, storage });
      } catch (err) {
        if (err instanceof BackgroundMissingError) {
          throw new HttpError(
            409,
            'The map image of this crop is missing from storage. Stop, and tell the person.',
            { details: { code: BACKGROUND_MISSING } },
          );
        }
        throw err;
      }
      if (rendered.blank) {
        // A blank crop is answered with no rows, under its own locked write.
        await withAgentRun(pool, { ...addressOf(req), lock: true }, (client, ctx) =>
          storeCropAnswer(client, {
            tenantId: ctx.tenantId,
            graveyardId: ctx.graveyardId,
            graveyardSlug: req.params.graveyard,
            run: ctx.run,
            n: picked.n,
            rows: [],
          }),
        );
        res.status(204).end();
        return;
      }
      res.type('png').send(rendered.png);
    }),
  );

  router.get(
    `${BASE}/crops/:n/known`,
    handle(async (req, res) => {
      const rows = await withAgentRun(pool, addressOf(req), async (_client, { run }) => {
        const { crop } = cropOf(run, req.params.n);
        return knownRowsForCrop(run.known_rows, crop);
      });
      res.json({ rows });
    }),
  );

  router.put(
    `${BASE}/crops/:n`,
    express.json({ limit: '100kb' }),
    handle(async (req, res) => {
      const outcome = await withAgentRun(
        pool,
        { ...addressOf(req), lock: true },
        async (client, ctx) => {
          const { n, crop } = cropOf(ctx.run, req.params.n);
          const parsed = answerSchema.safeParse(req.body ?? {});
          if (!parsed.success) {
            throw new HttpError(400, 'The answer does not match the schema', {
              details: parsed.error.issues.map((issue) => ({
                path: issue.path.join('.') || 'body',
                message: issue.message,
              })),
            });
          }
          const checked = checkRows(parsed.data, { width: crop.width, height: crop.height });
          const stored = await storeCropAnswer(client, {
            tenantId: ctx.tenantId,
            graveyardId: ctx.graveyardId,
            graveyardSlug: req.params.graveyard,
            run: ctx.run,
            n,
            rows: checked.rows,
          });
          return { accepted: checked.rows.length, dropped: checked.dropped, ...stored };
        },
      );
      res.json({
        accepted: outcome.accepted,
        dropped: outcome.dropped,
        crops_done: outcome.crops_done,
        crops_total: outcome.crops_total,
        next: outcome.next,
        finished: outcome.finished,
      });
    }),
  );

  // Any other path under the agent address is not found, and never reaches the session.
  router.use('/api/agent', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  return router;
}
