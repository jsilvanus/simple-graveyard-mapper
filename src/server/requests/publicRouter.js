/**
 * Public endpoints for owner hide requests and error reports (P10), mounted at
 * /api/public. They are the only public POST routes. CORS here allows POST for
 * the configured origins (publicCors is GET-only for the read routes). Answers
 * are 202 with an empty body: nothing is echoed, and no mail goes to the
 * requester.
 */
import { Router } from 'express';
import { resolveGraveyard } from '../auth/db.js';
import { checkTenantPublicAccess } from '../auth/gate.js';
import { withTenant } from '../db/withTenant.js';
import { createTokenBucket } from '../middleware/rateLimit.js';
import { matchAllowedOrigin } from '../middleware/publicCors.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import { notifyStaff } from '../notify/mailRelay.js';
import { createErrorReport, createHideRequest } from './service.js';
import {
  errorReportSchema,
  hideRequestSchema,
  isHoneypotFilled,
  isOversized,
  parseRequestBody,
  requireGraveCodeShape,
} from './validation.js';

/** Stricter than the read routes: 10 submissions per hour per client address. */
export const REQUEST_RATE_LIMIT = { capacity: 10, windowMs: 60 * 60 * 1000 };

const PATHS = ['/:tenant/:graveyard/hide-requests', '/:tenant/:graveyard/error-reports'];

/**
 * @param {{
 *   pool: import('pg').Pool,
 *   corsOrigins?: readonly string[],
 *   mail?: object,
 *   baseUrl?: string,
 *   logger?: import('pino').Logger,
 *   notify?: typeof notifyStaff,
 * }} deps
 * @returns {import('express').Router}
 */
export function createPublicRequestRouter({
  pool,
  corsOrigins = [],
  mail = {},
  baseUrl = 'http://localhost:3000',
  secret,
  logger,
  notify = notifyStaff,
}) {
  const router = Router();
  const allowed = new Set(corsOrigins);
  const bucket = createTokenBucket(REQUEST_RATE_LIMIT);

  /** CORS for POST: echo an allowed origin, answer preflight, refuse other origins. */
  function cors(req, res, next) {
    res.append('Vary', 'Origin');
    const origin = matchAllowedOrigin(req.get('Origin'), allowed);
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Expose-Headers', 'Retry-After');
    }
    if (req.method === 'OPTIONS') {
      if (origin) {
        res.set('Access-Control-Allow-Methods', 'POST');
        res.set('Access-Control-Allow-Headers', 'Content-Type, X-Sigma-Gate-Token');
        res.set('Access-Control-Max-Age', '600');
      }
      res.status(204).end();
      return;
    }
    next();
  }

  function limit(req, res, next) {
    const result = bucket.take(req.ip ?? 'unknown');
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfter));
      res.status(429).json({ error: 'Too many requests' });
      return;
    }
    next();
  }

  /** Common front half: slugs, body size, honeypot. Returns the graveyard or null. */
  async function admit(req, res) {
    const { tenant, graveyard } = req.params;
    if (!SLUG_PATTERN.test(tenant) || !SLUG_PATTERN.test(graveyard)) {
      res.status(404).json({ error: 'Not found' });
      return null;
    }
    if (isOversized(req.body)) {
      res.status(413).json({ error: 'Request is too large' });
      return null;
    }
    const resolved = await resolveGraveyard(pool, tenant, graveyard);
    if (!resolved) {
      res.status(404).json({ error: 'Not found' });
      return null;
    }
    const access = await checkTenantPublicAccess(req, res, { pool, secret, baseUrl, tenant });
    if (!access.ok) return null;
    if (isHoneypotFilled(req.body)) {
      // Bots get the same answer as people, and nothing is stored.
      res.status(202).json({});
      return null;
    }
    return resolved;
  }

  /** Sends the staff notice after the row is committed; never affects the answer. */
  function notifyAfterStore(resolved, tenant, graveyard, kind) {
    notify({
      mail,
      baseUrl,
      tenantSlug: tenant,
      graveyardSlug: graveyard,
      graveyardName: resolved.graveyardName,
      kind,
      logger,
    }).catch(() => {});
  }

  router.options(PATHS, cors);

  router.post('/:tenant/:graveyard/hide-requests', cors, limit, async (req, res, next) => {
    try {
      const resolved = await admit(req, res);
      if (!resolved) return;
      const input = parseRequestBody(hideRequestSchema, req.body);
      requireGraveCodeShape(input.grave_code);
      await withTenant(pool, resolved.tenantId, (client) =>
        createHideRequest(client, {
          tenantId: resolved.tenantId,
          graveyardId: resolved.graveyardId,
          input,
        }),
      );
      notifyAfterStore(resolved, req.params.tenant, req.params.graveyard, 'hide_request');
      res.status(202).json({});
    } catch (err) {
      next(err);
    }
  });

  router.post('/:tenant/:graveyard/error-reports', cors, limit, async (req, res, next) => {
    try {
      const resolved = await admit(req, res);
      if (!resolved) return;
      const input = parseRequestBody(errorReportSchema, req.body);
      if (input.grave_code !== undefined) requireGraveCodeShape(input.grave_code);
      await withTenant(pool, resolved.tenantId, (client) =>
        createErrorReport(client, {
          tenantId: resolved.tenantId,
          graveyardId: resolved.graveyardId,
          input,
        }),
      );
      notifyAfterStore(resolved, req.params.tenant, req.params.graveyard, 'error_report');
      res.status(202).json({});
    } catch (err) {
      next(err);
    }
  });

  return router;
}
