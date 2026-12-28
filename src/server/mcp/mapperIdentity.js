// Who may map over MCP, from the verified Tunnus token. Pure: the caller passes the
// verified claims and the settings the web sign-in trusts. Returns the person's group
// rights, or null when the token may not map at all. Groups are used for one request
// and never stored, logged or returned.
import { isPlatformAdmin, parseGraveyardGroupRights, parseGroupRights } from '../auth/rights.js';

function trimSlash(value) {
  return typeof value === 'string' ? value.replace(/\/+$/, '') : '';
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
 * @returns {null | { sub: string, groupRights: Record<string, string[]>,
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
  if (authMode !== 'oidc' && authMode !== 'both') return null;
  const issuer = trimSlash(oidcIssuer);
  if (!issuer || trimSlash(mcpIssuer) !== issuer) return null;
  // Anonymous logins, and agents, are never mappers.
  if (claims.anonymous === true) return null;
  if (Array.isArray(claims.amr) && claims.amr.includes('anonymous')) return null;
  if (typeof claims.sub === 'string' && claims.sub.startsWith('anon:')) return null;
  if (claims.account_type === 'agent') return null;
  if (typeof claims.sub !== 'string' || claims.sub === '') return null;
  const groups = claims[groupsClaim];
  if (!Array.isArray(groups)) return null;
  const strings = groups.filter((g) => typeof g === 'string');
  return {
    sub: claims.sub,
    groupRights: parseGroupRights(strings, groupPrefix),
    graveyardGroupRights: parseGraveyardGroupRights(strings, groupPrefix),
    platformAdmin: isPlatformAdmin(strings, platformAdminGroup),
  };
}
