// POST /mcp: the Streamable HTTP endpoint, stateless (a new server and
// transport per request). Every request needs a live bearer token; anything
// else gets 401 with a WWW-Authenticate challenge that points at the protected
// resource metadata. An invalid token is never treated as anonymous.
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { findAccessToken, resolveTunnusGrant } from '../oauth/store.js';
import { createMcpServer } from './tools.js';
import { MCP_ADVERTISED_SCOPES, MCP_SCOPE } from './terms.js';

/**
 * @param {string} baseUrl
 * @param {string} [error] RFC 6750 error code, when a token was sent but failed
 * @param {string} [scope] the scopes to advertise (the required one is MCP_SCOPE)
 */
export function wwwAuthenticate(baseUrl, error, scope = MCP_SCOPE) {
  const base = `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp", scope="${scope}"`;
  return error ? `${base}, error="${error}"` : base;
}

const PUBLIC_DISCOVERY_METHODS = new Set([
  'server/discover',
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
]);

/**
 * True when the JSON-RPC body only invokes MCP handshake/discovery methods
 * (`server/discover`, `initialize`, `notifications/initialized`, `ping`,
 * `tools/list`), so an aggregator such as toolhub-gateway can index the tool
 * schema without a user token while `tools/call` and `resources/read` still
 * require authentication. `server/discover` is the probe newer-protocol clients
 * send first; answering it unauthenticated (with "method not found" or the SDK's
 * own result) lets them fall back to `initialize` instead of giving up on a 401.
 * @param {unknown} body
 * @returns {boolean}
 */
function isPublicDiscoveryBody(body) {
  if (!body || typeof body !== 'object') return false;
  const messages = Array.isArray(body) ? body : [body];
  return (
    messages.length > 0 &&
    messages.every(
      (msg) =>
        msg &&
        typeof msg === 'object' &&
        typeof msg.method === 'string' &&
        PUBLIC_DISCOVERY_METHODS.has(msg.method),
    )
  );
}

/**
 * @param {import('express').Router} router
 * @param {{
 *   pool: import('pg').Pool,
 *   baseUrl: string,
 *   limiter: { take: (id: string) => object },
 *   oauthIssuer?: string,
 *   verifyToken?: (token: string) => Promise<{ ok: true, sub: string, clientId: string, anonymous: boolean } | { ok: false, reason: string }>,
 * }} deps
 */
export function mountMcpEndpoint(router, { pool, baseUrl, limiter, oauthIssuer, verifyToken }) {
  const challengeScope = oauthIssuer ? MCP_ADVERTISED_SCOPES.join(' ') : MCP_SCOPE;
  const methodNotAllowed = (_req, res) =>
    res
      .status(405)
      .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });

  router.post('/mcp', async (req, res, next) => {
    try {
      const header = req.headers.authorization ?? '';
      let grant = null;
      let token = '';
      let anonymous = false;

      if (!header.startsWith('Bearer ')) {
        if (!isPublicDiscoveryBody(req.body)) {
          res.set('WWW-Authenticate', wwwAuthenticate(baseUrl, undefined, challengeScope));
          res.status(401).json({ error: 'unauthorized' });
          return;
        }
      } else {
        token = header.slice('Bearer '.length);
        if (verifyToken) {
          const verified = await verifyToken(token);
          if (!verified.ok) {
            res.set('WWW-Authenticate', wwwAuthenticate(baseUrl, 'invalid_token', challengeScope));
            res.status(401).json({ error: 'invalid_token' });
            return;
          }
          anonymous = verified.anonymous;
          grant = await resolveTunnusGrant(pool, {
            issuer: oauthIssuer ?? '',
            clientId: verified.clientId,
            sub: verified.sub,
          });
        } else {
          grant = await findAccessToken(pool, token);
        }

        if (!grant) {
          res.set('WWW-Authenticate', wwwAuthenticate(baseUrl, 'invalid_token', challengeScope));
          res.status(401).json({ error: 'invalid_token' });
          return;
        }
      }

      const server = createMcpServer({
        pool,
        baseUrl,
        grantId: grant?.grant_id ?? null,
        limiter,
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      if (grant) {
        req.auth = {
          token,
          clientId: grant.client_id,
          scopes: [MCP_SCOPE],
          extra: { grantId: grant.grant_id, ...(verifyToken ? { anonymous } : {}) },
        };
      }
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/mcp', methodNotAllowed);
  router.delete('/mcp', methodNotAllowed);
}
