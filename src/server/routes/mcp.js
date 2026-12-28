import { Router } from 'express';
import { createDiscoveryRouter, createOAuthRouter } from '../oauth/router.js';
import { createTunnusJwtVerifier } from '../oauth/tunnus.js';
import { mountMcpEndpoint } from '../mcp/http.js';
import { createGrantLimiter } from '../mcp/rateLimits.js';

/**
 * The public MCP surface: discovery documents, the OAuth server (when no
 * external Tunnus issuer is configured) and /mcp.
 * Mounted at the host root, because the discovery paths must be there.
 *
 * @param {{
 *   pool: import('pg').Pool,
 *   baseUrl: string,
 *   secret: string,
 *   oauthIssuer?: string,
 *   verifyToken?: (token: string) => Promise<{ ok: true, sub: string, clientId: string, anonymous: boolean } | { ok: false, reason: string }>,
 *   limiter?: ReturnType<typeof createGrantLimiter>,
 *   mapping?: Parameters<typeof mountMcpEndpoint>[1]['mapping'],
 * }} deps
 * @returns {import('express').Router}
 */
export function createMcpRouter({
  pool,
  baseUrl,
  secret,
  oauthIssuer,
  verifyToken,
  limiter = createGrantLimiter(),
  mapping,
}) {
  const router = Router();
  router.use(createDiscoveryRouter({ baseUrl, oauthIssuer }));
  if (!oauthIssuer) {
    router.use(createOAuthRouter({ pool, baseUrl, secret }));
  }
  const tokenVerifier =
    verifyToken ??
    (oauthIssuer
      ? createTunnusJwtVerifier({ issuer: oauthIssuer, audience: `${baseUrl}/mcp` })
      : undefined);
  mountMcpEndpoint(router, {
    pool,
    baseUrl,
    limiter,
    oauthIssuer,
    verifyToken: tokenVerifier,
    mapping,
  });
  return router;
}
