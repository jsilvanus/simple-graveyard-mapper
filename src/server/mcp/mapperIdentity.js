// Who may map over MCP, from the verified Tunnus token. Pure: the caller passes the
// verified claims and the settings the web sign-in trusts. Returns the group rights of
// the person or agent in the token, or null when it may not map at all. An agent
// (`account_type: agent`) goes only by its own token: never its owner's rights, and the
// caller must leave database grants out for it. Groups are used for one request and
// never stored, logged or returned.
import { isPlatformAdmin, parseGraveyardGroupRights, parseGroupRights } from '../auth/rights.js';

function trimSlash(value) {
  return typeof value === 'string' ? value.replace(/\/+$/, '') : '';
}

/**
 * Whether this server can map over MCP at all: the web sign-in uses OIDC and the MCP
 * tokens come from that same issuer.
 *
 * @param {{ authMode: string, oidcIssuer: string | undefined, mcpIssuer: string | undefined }} input
 */
export function canServerMap({ authMode, oidcIssuer, mcpIssuer }) {
  if (authMode !== 'oidc' && authMode !== 'both') return false;
  const issuer = trimSlash(oidcIssuer);
  return Boolean(issuer) && trimSlash(mcpIssuer) === issuer;
}

/**
 * @param {{
 *   claims: Record<string, any>,
 *   authMode: string,
 *   oidcIssuer: string | undefined,
 *   mcpIssuer: string | undefined,
 *   groupsClaim: string,
 *   groupPrefix?: string,
 *   platformAdminGroup?: string,
 * }} input
 * @returns {null | { sub: string, agent: boolean, groupRights: Record<string, string[]>,
 *   graveyardGroupRights: Record<string, Record<string, string[]>>, platformAdmin: boolean }}
 */
export function mapperIdentity({
  claims,
  authMode,
  oidcIssuer,
  mcpIssuer,
  groupsClaim,
  groupPrefix = 'parish/',
  platformAdminGroup,
}) {
  if (!claims || typeof claims !== 'object') return null;
  // Groups come from the same issuer the web sign-in trusts, and only with OIDC on.
  if (!canServerMap({ authMode, oidcIssuer, mcpIssuer })) return null;
  // Anonymous logins are never mappers, and nor is an account type we do not know.
  if (claims.anonymous === true) return null;
  if (Array.isArray(claims.amr) && claims.amr.includes('anonymous')) return null;
  if (typeof claims.sub === 'string' && claims.sub.startsWith('anon:')) return null;
  const agent = claims.account_type === 'agent';
  if (claims.account_type !== undefined && !agent) return null;
  if (typeof claims.sub !== 'string' || claims.sub === '') return null;
  const groups = claims[groupsClaim];
  if (!Array.isArray(groups)) return null;
  const strings = groups.filter((g) => typeof g === 'string');
  return {
    sub: claims.sub,
    agent,
    groupRights: parseGroupRights(strings, groupPrefix),
    graveyardGroupRights: parseGraveyardGroupRights(strings, groupPrefix),
    platformAdmin: isPlatformAdmin(strings, platformAdminGroup),
  };
}
