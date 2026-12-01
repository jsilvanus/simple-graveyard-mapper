import { Router } from 'express';

/**
 * @param {{ pool: { query: (sql: string) => Promise<unknown> } }} deps
 * @returns {import('express').Router}
 */
export function createHealthRouter({ pool }) {
  const router = Router();

  router.get('/healthz', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  return router;
}
