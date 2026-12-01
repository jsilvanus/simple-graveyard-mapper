import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
import { createAuthRouter } from './auth/router.js';
import { sessionMiddleware } from './auth/session.js';
import { createAdminRouter } from './routes/admin.js';
import { createHealthRouter } from './routes/health.js';
import { createMetricsRouter } from './routes/metrics.js';
import { createPublicRouter } from './routes/public.js';
import { createStorage } from './storage/index.js';

/** The map save route takes a larger JSON body; it has its own parser. */
const MAP_SAVE_PATH = /^\/api\/admin\/t\/[^/]+\/g\/[^/]+\/map\/working$/;

/**
 * Builds the Express application. Route modules added in later phases are
 * mounted here.
 *
 * @param {{
 *   config: { metricsBearerToken?: string, isProduction: boolean },
 *   pool: { query: (sql: string) => Promise<unknown> },
 *   logger: import('pino').Logger,
 *   metrics: ReturnType<typeof import('./services/metrics.js').createMetrics>,
 *   storage?: ReturnType<typeof createStorage>, storage driver (defaults to config.storage)
 * }} deps
 * @returns {import('express').Express}
 */
export function buildApp({
  config,
  pool,
  logger,
  metrics,
  storage = createStorage(config.storage),
}) {
  const app = express();
  app.disable('x-powered-by');

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/healthz' },
    }),
  );
  app.use(helmet());
  app.use(metrics.middleware);
  const jsonBody = express.json({ limit: '100kb' });
  app.use((req, res, next) =>
    req.method === 'PUT' && MAP_SAVE_PATH.test(req.path) ? next() : jsonBody(req, res, next),
  );

  app.use(createHealthRouter({ pool }));
  app.use(createMetricsRouter({ config, metrics }));

  app.use(sessionMiddleware({ config, pool }));
  app.use('/auth', createAuthRouter({ config, pool, logger }));
  app.use('/api/admin', createAdminRouter({ config, pool, storage }));
  app.use('/api/public', createPublicRouter({ pool, storage }));

  app.use(notFoundHandler);
  app.use(createErrorHandler({ config, logger }));
  return app;
}
