import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';

/** @param {string} value */
function digest(value) {
  return createHash('sha256').update(value).digest();
}

/**
 * GET /metrics, Prometheus text format.
 *
 * - METRICS_BEARER_TOKEN set: requires `Authorization: Bearer <token>` (401 otherwise).
 * - Token unset in production: 404, the endpoint does not exist.
 * - Token unset elsewhere: open, for local development only (logged at start-up).
 *
 * @param {{ config: { metricsBearerToken?: string, isProduction: boolean }, metrics: { registry: import('prom-client').Registry } }} deps
 * @returns {import('express').Router}
 */
export function createMetricsRouter({ config, metrics }) {
  const router = Router();
  const token = config.metricsBearerToken;

  router.get('/metrics', async (req, res) => {
    if (!token) {
      if (config.isProduction) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
    } else {
      const header = req.get('authorization') ?? '';
      const supplied = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
      if (!timingSafeEqual(digest(supplied), digest(token))) {
        res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'Unauthorized' });
        return;
      }
    }

    res.set('Content-Type', metrics.registry.contentType);
    res.send(await metrics.registry.metrics());
  });

  return router;
}
