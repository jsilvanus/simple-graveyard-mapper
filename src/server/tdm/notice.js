// Text and data mining (TDM) reservation: the pure model behind the machine-
// readable reservation (W3C TDMRep, ODRL policy) and the human-readable notice.
// No I/O here, so every rule can be tested directly. The rights texts and the
// contact come from one tenant's row (tenant_rights()); the generic defaults
// are the Finnish strings in src/web/shared/i18n/fi.js.
import { t } from '../../web/shared/i18n/fi.js';

/** The value of tdm-reservation in headers, meta tags and the notice. Always on. */
export const TDM_RESERVATION = 1;

/** The ODRL and vCard vocabularies the policy document uses. */
const ODRL_CONTEXT = 'http://www.w3.org/ns/odrl.jsonld';
const VCARD_NS = 'http://www.w3.org/2006/vcard/ns#';
const TDMREP_PROFILE = 'http://www.w3.org/ns/tdmrep';

/**
 * The path part of BASE_URL without a trailing slash ('' at the host root).
 * @param {string} baseUrl
 * @returns {string}
 */
export function basePath(baseUrl) {
  return new URL(baseUrl).pathname.replace(/\/+$/, '');
}

/**
 * Absolute URL of the public API root of a tenant, without a trailing slash.
 * @param {string} baseUrl
 * @param {string} tenant
 */
export function publicApiBase(baseUrl, tenant) {
  return `${baseUrl.replace(/\/+$/, '')}/api/public/${encodeURIComponent(tenant)}`;
}

/**
 * The generated policy document of a tenant, always served by this app.
 * @param {string} baseUrl
 * @param {string} tenant
 */
export function ownPolicyUrl(baseUrl, tenant) {
  return `${publicApiBase(baseUrl, tenant)}/tdm-policy.json`;
}

/**
 * The policy URL that responses point to: the tenant's own URL when it set one,
 * otherwise the generated document.
 * @param {{ baseUrl: string, tenant: string, customUrl?: string | null }} options
 */
export function policyUrl({ baseUrl, tenant, customUrl }) {
  return customUrl || ownPolicyUrl(baseUrl, tenant);
}

/**
 * Empty strings count as unset. Returns the value, or null.
 * @param {unknown} value
 * @returns {string | null}
 */
function present(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Replaces {name} and {email} in a tenant's request text. Values are plain
 * strings: the result is text, never markup.
 * @param {string} template
 * @param {{ name: string | null, email: string | null }} values
 */
export function fillRequestTemplate(template, { name, email }) {
  return template
    .split('{name}')
    .join(name ?? '')
    .split('{email}')
    .join(email ?? '');
}

/**
 * The request sentence: the tenant's own text (placeholders filled), or the
 * generic sentence when a name or an email is set, or null (no sentence).
 * @param {{ name: string | null, email: string | null, template: string | null }} values
 * @returns {string | null}
 */
export function requestSentence({ name, email, template }) {
  if (template) return fillRequestTemplate(template, { name, email });
  if (name && email) return t('tdm.requestDefault', { name, email });
  if (name) return t('tdm.requestDefaultName', { name });
  if (email) return t('tdm.requestDefaultEmail', { email });
  return null;
}

/**
 * The notice shown to people and in JSON responses.
 *
 * @param {{
 *   baseUrl: string,
 *   tenant: string,
 *   rights?: {
 *     rights_holder_name?: string | null,
 *     rights_holder_email?: string | null,
 *     tdm_policy_url?: string | null,
 *     grave_data_notice?: string | null,
 *     grave_data_request?: string | null,
 *   } | null,
 * }} options a tenant's row, or null when the tenant has no settings
 * @returns {{ tdm_reservation: number, tdm_policy: string, text: string,
 *   request: string | null, email: string | null }}
 */
export function resolveNotice({ baseUrl, tenant, rights }) {
  const name = present(rights?.rights_holder_name);
  const email = present(rights?.rights_holder_email);
  return {
    tdm_reservation: TDM_RESERVATION,
    tdm_policy: policyUrl({ baseUrl, tenant, customUrl: present(rights?.tdm_policy_url) }),
    text: present(rights?.grave_data_notice) ?? t('tdm.noticeDefault'),
    request: requestSentence({
      name,
      email,
      template: present(rights?.grave_data_request),
    }),
    // The contact address alone, so a client can make it a mailto link.
    email,
  };
}

/**
 * The ODRL policy (JSON-LD) of a tenant, as TDMRep expects: no permissions,
 * one prohibition on text and data mining of the tenant's public data.
 *
 * @param {{
 *   baseUrl: string,
 *   tenant: string,
 *   tenantName: string,
 *   rights?: Parameters<typeof resolveNotice>[0]['rights'],
 * }} options
 */
export function buildOdrlPolicy({ baseUrl, tenant, tenantName, rights }) {
  const notice = resolveNotice({ baseUrl, tenant, rights });
  const assigner = { name: present(rights?.rights_holder_name) ?? tenantName };
  if (notice.email) assigner['vcard:hasEmail'] = `mailto:${notice.email}`;
  const policy = {
    '@context': [ODRL_CONTEXT, { vcard: VCARD_NS }],
    '@type': 'Offer',
    uid: ownPolicyUrl(baseUrl, tenant),
    profile: TDMREP_PROFILE,
    assigner,
    permission: [],
    prohibition: [{ action: 'tdm:mine', target: `${publicApiBase(baseUrl, tenant)}/` }],
  };
  if (notice.request) policy.note = notice.request;
  return policy;
}

/**
 * The generated /.well-known/tdmrep.json: per tenant, the public API, the map
 * pages and the search pages carry the reservation; a final catch-all entry
 * covers everything else under BASE_URL. The file must sit at the host root.
 *
 * @param {{ baseUrl: string, tenants: Array<{ tenant_slug: string, tdm_policy_url: string | null }> }} options
 * @returns {Array<Record<string, string | number>>}
 */
export function buildTdmRep({ baseUrl, tenants }) {
  const prefix = basePath(baseUrl);
  const entries = [];
  for (const { tenant_slug: tenant, tdm_policy_url: customUrl } of tenants) {
    const policy = policyUrl({ baseUrl, tenant, customUrl: present(customUrl) });
    for (const section of ['api/public', 'm', 's']) {
      entries.push({
        location: `${prefix}/${section}/${tenant}/*`,
        'tdm-reservation': TDM_RESERVATION,
        'tdm-policy': policy,
      });
    }
  }
  entries.push({ location: `${prefix}/*`, 'tdm-reservation': TDM_RESERVATION });
  return entries;
}
