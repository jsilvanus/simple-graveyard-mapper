import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
import { createAuthRouter } from './auth/router.js';
import { sessionMiddleware } from './auth/session.js';
import { createAdminRouter } from './routes/admin.js';
import { createHealthRouter } from './routes/health.js';
import { createMetricsRouter } from './routes/metrics.js';

/**
 * Builds the Express application. Route modules added in later phases are
 * mounted here.
 *
 * @param {{
 *   config: { metricsBearerToken?: string, isProduction: boolean },
 *   pool: { query: (sql: string) => Promise<unknown> },
 *   logger: import('pino').Logger,
 *   metrics: ReturnType<typeof import('./services/metrics.js').createMetrics>,
 * }} deps
 * @returns {import('express').Express}
 */
export function buildApp({ config, pool, logger, metrics }) {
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
  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter({ pool }));
  app.use(createMetricsRouter({ config, metrics }));

  app.use(sessionMiddleware({ config, pool }));
  app.use('/auth', createAuthRouter({ config, pool, logger }));
  app.use('/api/admin', createAdminRouter({ config, pool }));

  app.use(notFoundHandler);
  app.use(createErrorHandler({ config, logger }));
  return app;
}
