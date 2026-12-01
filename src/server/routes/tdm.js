import { Router } from 'express';
import { buildTdmRep } from '../tdm/notice.js';
import { listTenantPolicies } from '../tdm/service.js';

/**
 * GET /.well-known/tdmrep.json, generated from the tenants. Must be served from
 * the host root (see docs/operations.md).
 *
 * @param {{ pool: import('pg').Pool, baseUrl: string }} deps
 * @returns {import('express').Router}
 */
export function createWellKnownRouter({ pool, baseUrl }) {
  const router = Router();
  router.get('/.well-known/tdmrep.json', async (_req, res, next) => {
    try {
      const tenants = await listTenantPolicies(pool);
      res.set('Cache-Control', 'public, max-age=3600');
      res.type('application/json').send(JSON.stringify(buildTdmRep({ baseUrl, tenants })));
    } catch (err) {
      next(err);
    }
  });
  return router;
}
