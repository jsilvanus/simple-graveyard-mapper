// TDM reservation headers on every response. tdm-reservation: 1 is always sent.
// On a path that names a tenant (the public API, the map and search pages),
// tdm-policy points to that tenant's policy. The public paths name a tenant in
// the second segment, so the lookup is one indexed query per such request.
import { SLUG_PATTERN } from '../services/tenancy.js';
import { loadTenantRights } from './service.js';
import { ownPolicyUrl, policyUrl, TDM_RESERVATION } from './notice.js';

const TENANT_PATH = /^\/(?:api\/public|m|s)\/([^/]+)(?:\/|$)/;

/**
 * @param {{ pool: import('pg').Pool, baseUrl: string }} options
 * @returns {import('express').RequestHandler}
 */
export function tdmHeaders({ pool, baseUrl }) {
  return async (req, res, next) => {
    res.set('tdm-reservation', String(TDM_RESERVATION));
    const match = TENANT_PATH.exec(req.path);
    if (match && SLUG_PATTERN.test(match[1])) {
      const tenant = match[1];
      let customUrl = null;
      try {
        customUrl = (await loadTenantRights(pool, tenant))?.tdm_policy_url ?? null;
      } catch {
        // A failed lookup still sends the generated policy; the response itself is unaffected.
        customUrl = null;
      }
      res.set(
        'tdm-policy',
        customUrl ? policyUrl({ baseUrl, tenant, customUrl }) : ownPolicyUrl(baseUrl, tenant),
      );
    }
    next();
  };
}
