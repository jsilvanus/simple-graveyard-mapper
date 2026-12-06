import { HttpError } from '../middleware/errors.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import { grantRightsFor, findTenantBySlug, resolveGraveyard } from './db.js';
import { effectiveRights, RIGHTS } from './rights.js';

/** @type {import('express').RequestHandler} */
export function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Sign in required'));
  next();
}

/** @type {import('express').RequestHandler} */
export function requirePlatformAdmin(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Sign in required'));
  if (!req.user.platformAdmin) return next(new HttpError(403, 'Platform admin required'));
  next();
}

/**
 * CSRF defence in addition to SameSite=Lax: state-changing requests must carry
 * an Origin (or, failing that, Referer) equal to the origin of BASE_URL.
 *
 * @param {string} baseUrl
 * @returns {import('express').RequestHandler}
 */
export function requireSameOrigin(baseUrl) {
  const expected = new URL(baseUrl).origin;
  return function sameOrigin(req, _res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (typeof origin === 'string') {
      if (origin === expected) return next();
      return next(new HttpError(403, 'Cross-origin request refused'));
    }
    const referer = req.headers.referer;
    if (typeof referer === 'string') {
      try {
        if (new URL(referer).origin === expected) return next();
      } catch {
        // fall through to refusal
      }
    }
    return next(new HttpError(403, 'Cross-origin request refused'));
  };
}

/**
 * Requires a right for the tenant (from the URL's tenant slug) and optionally
 * for one graveyard. Sets req.tenant, req.graveyard and req.rights.
 *
 * Tenant-level checks use group rights only. Graveyard-level checks add the
 * grants for that graveyard. A platform admin has no implicit tenant rights.
 *
 * @param {import('pg').Pool} pool
 * @param {string} right
 * @param {{ tenantParam?: string, graveyardParam?: string }} [options]
 * @returns {import('express').RequestHandler}
 */
export function requireRight(pool, right, { tenantParam = 'tenant', graveyardParam } = {}) {
  if (!RIGHTS.includes(right)) throw new TypeError(`unknown right: ${right}`);
  return async function rightGuard(req, _res, next) {
    try {
      if (!req.user) throw new HttpError(401, 'Sign in required');
      const tenantSlug = req.params[tenantParam];
      if (typeof tenantSlug !== 'string' || !SLUG_PATTERN.test(tenantSlug)) {
        throw new HttpError(404, 'Tenant not found');
      }

      let tenant;
      let graveyard = null;
      let graveyardSlug = null;
      if (graveyardParam) {
        graveyardSlug = req.params[graveyardParam];
        const resolved = await resolveGraveyard(pool, tenantSlug, graveyardSlug);
        if (!resolved) throw new HttpError(404, 'Graveyard not found');
        tenant = { id: resolved.tenantId, slug: tenantSlug };
        graveyard = {
          id: resolved.graveyardId,
          slug: graveyardSlug,
          name: resolved.graveyardName,
        };
      } else {
        const found = await findTenantBySlug(pool, tenantSlug);
        if (!found) throw new HttpError(404, 'Tenant not found');
        tenant = { id: found.id, slug: found.slug, name: found.name };
      }

      const groupRights = Object.hasOwn(req.user.groupRights, tenantSlug)
        ? req.user.groupRights[tenantSlug]
        : [];
      const tenantGraveyardGroups =
        graveyardSlug &&
        req.user.graveyardGroupRights &&
        Object.hasOwn(req.user.graveyardGroupRights, tenantSlug)
          ? req.user.graveyardGroupRights[tenantSlug]
          : null;
      const graveyardGroupRights =
        tenantGraveyardGroups && Object.hasOwn(tenantGraveyardGroups, graveyardSlug)
          ? tenantGraveyardGroups[graveyardSlug]
          : [];
      const grantRights = graveyard ? await grantRightsFor(pool, req.user.sub, graveyard.id) : [];
      const rights = effectiveRights({ groupRights, graveyardGroupRights, grantRights });
      if (!rights.includes(right)) throw new HttpError(403, 'Forbidden');

      req.tenant = tenant;
      req.graveyard = graveyard;
      req.rights = rights;
      next();
    } catch (err) {
      next(err);
    }
  };
}
