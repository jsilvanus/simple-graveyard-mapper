import { fileURLToPath } from 'node:url';
import express from 'express';
import pinoHttp from 'pino-http';
import { createErrorHandler, notFoundHandler } from './middleware/errors.js';
import { securityHeaders } from './middleware/security.js';
import { createAppGateRouter } from './auth/gate.js';
import { createAuthRouter } from './auth/router.js';
import { sessionMiddleware } from './auth/session.js';
import { createAdminRouter } from './routes/admin.js';
import { createAdminWebRouter } from './routes/adminWeb.js';
import { createHealthRouter } from './routes/health.js';
import { createMetricsRouter } from './routes/metrics.js';
import { createPublicRouter } from './routes/public.js';
import { createPublicPageRouter } from './routes/publicPages.js';
import { createStaticRouter } from './routes/static.js';
import { createWellKnownRouter } from './routes/tdm.js';
import { createMcpRouter } from './routes/mcp.js';
import { createAgentRouter } from './routes/agent.js';
import { tdmHeaders } from './tdm/headers.js';
import { createStorage } from './storage/index.js';
import { readerFromConfig } from './ai/claude.js';

/** Build output (vite build): browser bundles and the embed script. */
const DEFAULT_DIST_DIR = fileURLToPath(new URL('../../dist/', import.meta.url));

/** Map save routes take larger JSON bodies; each route owns its parser limit. */
const WORKING_SAVE_PATH = /^\/api\/admin\/t\/[^/]+\/g\/[^/]+\/map\/working$/;
const DRAFT_SAVE_PATH = /^\/api\/admin\/t\/[^/]+\/g\/[^/]+\/map\/draft$/;
const CHECKPOINT_SAVE_PATH = /^\/api\/admin\/t\/[^/]+\/g\/[^/]+\/map\/checkpoint$/;
/** An agent run may carry the known rows of a large area (its route sets 1 MB itself). */
const AGENT_RUNS_PATH = /^\/api\/admin\/t\/[^/]+\/g\/[^/]+\/ai-mapping\/agent-runs$/;

function isLargeMapSaveRequest(req) {
  return (
    (req.method === 'PUT' && WORKING_SAVE_PATH.test(req.path)) ||
    (req.method === 'POST' && DRAFT_SAVE_PATH.test(req.path)) ||
    (req.method === 'POST' && CHECKPOINT_SAVE_PATH.test(req.path)) ||
    (req.method === 'POST' && AGENT_RUNS_PATH.test(req.path))
  );
}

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
 *   distDir?: string, absolute path of the build output (defaults to dist/)
 *   aiReader?: { readRows: Function }, AI mapping reader (tests); defaults to one built from config when a key is set
 * }} deps
 * @returns {import('express').Express}
 */
export function buildApp({
  config,
  pool,
  logger,
  metrics,
  storage = createStorage(config.storage),
  distDir = DEFAULT_DIST_DIR,
  aiReader = readerFromConfig(config, logger),
}) {
  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy, req.ip (used by the public rate limit) is the client
  // address only when the hops the proxy adds are trusted.
  app.set('trust proxy', config.trustProxyHops ?? 0);

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/healthz' },
    }),
  );
  app.use(securityHeaders({ isProduction: config.isProduction }));
  // TDM reservation: tdm-reservation on every response, tdm-policy on tenant paths (P12).
  app.use(tdmHeaders({ pool, baseUrl: config.baseUrl }));
  app.use(metrics.middleware);
  const jsonBody = express.json({ limit: '100kb' });
  app.use((req, res, next) => (isLargeMapSaveRequest(req) ? next() : jsonBody(req, res, next)));

  app.use(createHealthRouter({ pool }));
  app.use(createMetricsRouter({ config, metrics }));
  // The agent's routes (AI mapping by Claude Code): bearer key only. Mounted before the
  // site password gate, which an agent does not have, and before the session, which
  // never sees their requests. The key the run was made with is the stronger check.
  app.use(createAgentRouter({ pool, storage }));
  app.use(createAppGateRouter({ config }));
  app.use(createStaticRouter({ distDir }));
  app.use(createWellKnownRouter({ pool, baseUrl: config.baseUrl }));
  // Public MCP server and its OAuth server (P12c): no session, bearer tokens only.
  app.use(
    createMcpRouter({
      pool,
      baseUrl: config.baseUrl,
      secret: config.sessionSecret,
      oauthIssuer: config.mcp?.oauthIssuer,
      mapping: { storage, ai: config.ai, auth: config.auth },
    }),
  );

  app.use(sessionMiddleware({ config, pool }));
  app.use('/auth', createAuthRouter({ config, pool, logger }));
  app.use('/api/admin', createAdminRouter({ config, pool, storage, aiReader, logger }));
  app.use(
    '/api/public',
    createPublicRouter({
      pool,
      storage,
      corsOrigins: config.corsOrigins,
      mail: config.mail,
      baseUrl: config.baseUrl,
      secret: config.sessionSecret,
      isProduction: config.isProduction,
      logger,
    }),
  );
  app.use(
    createPublicPageRouter({
      pool,
      baseUrl: config.baseUrl,
      secret: config.sessionSecret,
      isProduction: config.isProduction,
      distDir,
    }),
  );
  app.use(createAdminWebRouter({ distDir, baseUrl: config.baseUrl, authMode: config.auth?.mode }));

  app.use(notFoundHandler);
  app.use(createErrorHandler({ config, logger }));
  return app;
}
