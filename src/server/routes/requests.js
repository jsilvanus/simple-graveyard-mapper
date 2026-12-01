/**
 * Staff inbox API for owner requests (P10), mounted inside the admin router at
 * /t/:tenant/g/:graveyard. Needs the `requests` right on the graveyard (admin
 * implies it). Only these routes read the contact fields.
 */
import { Router } from 'express';
import { requireRight } from '../auth/middleware.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import {
  closeErrorReport,
  decideHideRequest,
  ERROR_FILTERS,
  getErrorReport,
  getHideRequest,
  HIDE_FILTERS,
  listErrorReports,
  listHideRequests,
} from '../requests/service.js';
import {
  errorDecisionSchema,
  hideDecisionSchema,
  parseRequestBody,
} from '../requests/validation.js';

/** @param {string | undefined} value @param {string[]} allowed @returns {string} */
function filterParam(value, allowed) {
  if (value === undefined || value === '') return 'open';
  if (!allowed.includes(value))
    throw new HttpError(400, `status must be one of: ${allowed.join(', ')}`);
  return value;
}

/**
 * @param {{ pool: import('pg').Pool }} deps
 * @returns {import('express').Router}
 */
export function createRequestRouter({ pool }) {
  const router = Router();
  const base = '/t/:tenant/g/:graveyard';
  const guard = requireRight(pool, 'requests', { graveyardParam: 'graveyard' });

  /** Runs a handler and forwards errors. */
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

  router.get(
    `${base}/hide-requests`,
    guard,
    handle(async (req, res) => {
      const filter = filterParam(req.query.status, HIDE_FILTERS);
      const requests = await withTenant(pool, req.tenant.id, (client) =>
        listHideRequests(client, req.graveyard.id, filter),
      );
      res.set('Cache-Control', 'no-store');
      res.json({ requests });
    }),
  );

  router.get(
    `${base}/hide-requests/:id`,
    guard,
    handle(async (req, res) => {
      const request = await withTenant(pool, req.tenant.id, (client) =>
        getHideRequest(client, req.graveyard.id, req.params.id),
      );
      res.set('Cache-Control', 'no-store');
      res.json({ request });
    }),
  );

  router.patch(
    `${base}/hide-requests/:id`,
    guard,
    handle(async (req, res) => {
      const body = parseRequestBody(hideDecisionSchema, req.body);
      const result = await withTenant(pool, req.tenant.id, (client) =>
        decideHideRequest(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          id: req.params.id,
          actorSub: req.user.sub,
          decision: body.decision,
          verification: body.verification ?? null,
          note: body.note,
        }),
      );
      res.json(result);
    }),
  );

  router.get(
    `${base}/error-reports`,
    guard,
    handle(async (req, res) => {
      const filter = filterParam(req.query.status, ERROR_FILTERS);
      const reports = await withTenant(pool, req.tenant.id, (client) =>
        listErrorReports(client, req.graveyard.id, filter),
      );
      res.set('Cache-Control', 'no-store');
      res.json({ reports });
    }),
  );

  router.get(
    `${base}/error-reports/:id`,
    guard,
    handle(async (req, res) => {
      const report = await withTenant(pool, req.tenant.id, (client) =>
        getErrorReport(client, req.graveyard.id, req.params.id),
      );
      res.set('Cache-Control', 'no-store');
      res.json({ report });
    }),
  );

  router.patch(
    `${base}/error-reports/:id`,
    guard,
    handle(async (req, res) => {
      const body = parseRequestBody(errorDecisionSchema, req.body);
      const report = await withTenant(pool, req.tenant.id, (client) =>
        closeErrorReport(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          id: req.params.id,
          actorSub: req.user.sub,
          note: body.note,
        }),
      );
      res.json({ report });
    }),
  );

  return router;
}
