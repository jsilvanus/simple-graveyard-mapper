// POST /mcp: the Streamable HTTP endpoint, stateless (a new server and
// transport per request). Every request needs a live bearer token; anything
// else gets 401 with a WWW-Authenticate challenge that points at the protected
// resource metadata. An invalid token is never treated as anonymous.
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { findAccessToken } from '../oauth/store.js';
import { createMcpServer } from './tools.js';
import { MCP_SCOPE } from './terms.js';

/**
 * @param {string} baseUrl
 * @param {string} [error] RFC 6750 error code, when a token was sent but failed
 */
export function wwwAuthenticate(baseUrl, error) {
  const base = `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPE}"`;
  return error ? `${base}, error="${error}"` : base;
}

/**
 * @param {import('express').Router} router
 * @param {{ pool: import('pg').Pool, baseUrl: string, limiter: { take: (id: string) => object } }} deps
 */
export function mountMcpEndpoint(router, { pool, baseUrl, limiter }) {
  const methodNotAllowed = (_req, res) =>
    res
      .status(405)
      .json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });

  router.post('/mcp', async (req, res, next) => {
    try {
      const header = req.headers.authorization ?? '';
      if (!header.startsWith('Bearer ')) {
        res.set('WWW-Authenticate', wwwAuthenticate(baseUrl));
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      const grant = await findAccessToken(pool, header.slice('Bearer '.length));
      if (!grant) {
        res.set('WWW-Authenticate', wwwAuthenticate(baseUrl, 'invalid_token'));
        res.status(401).json({ error: 'invalid_token' });
        return;
      }

      const server = createMcpServer({ pool, baseUrl, grantId: grant.grant_id, limiter });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      req.auth = {
        token: header.slice('Bearer '.length),
        clientId: grant.client_id,
        scopes: [MCP_SCOPE],
        extra: { grantId: grant.grant_id },
      };
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/mcp', methodNotAllowed);
  router.delete('/mcp', methodNotAllowed);
}
