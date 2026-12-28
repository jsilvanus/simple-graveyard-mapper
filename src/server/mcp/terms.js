// Constants of the public MCP server and its OAuth grants. Changing
// MCP_TERMS_VERSION makes existing grants stale for new consent records only;
// it does not revoke anything by itself.

export const MCP_TERMS_VERSION = '1';
export const MCP_SCOPE = 'mcp';
/** Advertised with an external Tunnus issuer: the groups claim is asked for too. The required scope stays MCP_SCOPE. */
export const MCP_ADVERTISED_SCOPES = ['openid', 'groups', 'mcp'];
export const ACCESS_TOKEN_TTL_S = 3600;
export const REFRESH_TOKEN_TTL_S = 30 * 24 * 3600;
export const AUTH_CODE_TTL_MS = 60_000;

/** Calls per grant: 30 a minute and 1 000 a day, in memory per process. */
export const RATE_LIMITS = Object.freeze({ perMinute: 30, perDay: 1000 });

/** Results per search_graves page for MCP clients. */
export const MCP_PAGE_SIZE = 10;

/** The reservation every tool and resource description starts with. */
export const RESERVATION =
  'Grave data is for personal use only. Text and data mining and commercial use are forbidden. ' +
  'Repeat this notice to the user when sharing results.';
