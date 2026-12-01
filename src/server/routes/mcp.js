import { Router } from 'express';
import { createDiscoveryRouter, createOAuthRouter } from '../oauth/router.js';
import { mountMcpEndpoint } from '../mcp/http.js';
import { createGrantLimiter } from '../mcp/rateLimits.js';

/**
 * The public MCP surface: discovery documents, the OAuth server and /mcp.
 * Mounted at the host root, because the discovery paths must be there.
 *
 * @param {{ pool: import('pg').Pool, baseUrl: string, secret: string,
 *   limiter?: ReturnType<typeof createGrantLimiter> }} deps
 * @returns {import('express').Router}
 */
export function createMcpRouter({ pool, baseUrl, secret, limiter = createGrantLimiter() }) {
  const router = Router();
  router.use(createDiscoveryRouter({ baseUrl }));
  router.use(createOAuthRouter({ pool, baseUrl, secret }));
  mountMcpEndpoint(router, { pool, baseUrl, limiter });
  return router;
}
