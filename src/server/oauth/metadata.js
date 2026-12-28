// OAuth 2.0 / MCP discovery documents (RFC 9728 and RFC 8414). The protected
// resource is <baseUrl>/mcp; its metadata lives at the path-inserted URL, and
// the root URL is kept for older clients.

/**
 * @param {string} baseUrl
 * @param {{ authorizationServers?: string[], scopes?: string[] }} [options]
 * @returns {{ protectedResource: object, authorizationServer: object }}
 */
export function discoveryDocuments(
  baseUrl,
  { authorizationServers = [baseUrl], scopes = ['mcp'] } = {},
) {
  const resource = `${baseUrl}/mcp`;
  return {
    protectedResource: {
      resource,
      authorization_servers: authorizationServers,
      scopes_supported: [...scopes],
      bearer_methods_supported: ['header'],
    },
    authorizationServer: {
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth/authorize`,
      token_endpoint: `${baseUrl}/oauth/token`,
      registration_endpoint: `${baseUrl}/oauth/register`,
      revocation_endpoint: `${baseUrl}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['mcp'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    },
  };
}
