// Text and data mining (TDM) reservation: the pure model behind the machine-
// readable reservation (W3C TDMRep, ODRL policy) and the human-readable notice.
// No I/O here, so every rule can be tested directly. The rights texts and the
// contact come from one tenant's row (tenant_rights()); the generic defaults
// are the Finnish strings in src/web/shared/i18n/fi.js.
import { DEFAULT_LANG, SUPPORTED, t } from '../../web/shared/i18n/index.js';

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
 * The tenant's own text of one kind in one language, falling back to the
 * tenant's Finnish text, then to null (the generic default applies).
 * Columns: grave_data_<kind> (fi), grave_data_<kind>_sv, grave_data_<kind>_en.
 * @param {Record<string, unknown> | null | undefined} rights
 * @param {'notice' | 'request'} kind
 * @param {string} lang
 * @returns {string | null}
 */
export function tenantText(rights, kind, lang) {
  const own = present(rights?.[`grave_data_${kind}${lang === DEFAULT_LANG ? '' : `_${lang}`}`]);
  return own ?? present(rights?.[`grave_data_${kind}`]);
}

/**
 * The request sentence in one language: the tenant's own text (placeholders
 * filled), or the generic sentence when a name or an email is set, or null.
 * @param {{ name: string | null, email: string | null, template: string | null, lang?: string }} values
 * @returns {string | null}
 */
export function requestSentence({ name, email, template, lang = DEFAULT_LANG }) {
  if (template) return fillRequestTemplate(template, { name, email });
  if (name && email) return t('tdm.requestDefault', { name, email }, lang);
  if (name) return t('tdm.requestDefaultName', { name }, lang);
  if (email) return t('tdm.requestDefaultEmail', { email }, lang);
  return null;
}

/**
 * The notice shown to people and in JSON responses.
 *
 * @param {{
 *   baseUrl: string,
 *   tenant: string,
 *   rights?: Record<string, string | null | undefined> | null,
 * }} options a tenant's row, or null when the tenant has no settings
 * @param {string} [options.lang] the language of the texts (fi, sv or en)
 * @returns {{ tdm_reservation: number, tdm_policy: string, lang: string, text: string,
 *   request: string | null, email: string | null }}
 */
export function resolveNotice({ baseUrl, tenant, rights, lang = DEFAULT_LANG }) {
  const name = present(rights?.rights_holder_name);
  const email = present(rights?.rights_holder_email);
  return {
    tdm_reservation: TDM_RESERVATION,
    tdm_policy: policyUrl({ baseUrl, tenant, customUrl: present(rights?.tdm_policy_url) }),
    lang,
    text: tenantText(rights, 'notice', lang) ?? t('tdm.noticeDefault', undefined, lang),
    request: requestSentence({
      name,
      email,
      template: tenantText(rights, 'request', lang),
      lang,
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
  // The note carries the request sentence in every supported language, once each.
  const notes = [
    ...new Set(
      SUPPORTED.map((lang) => resolveNotice({ baseUrl, tenant, rights, lang }).request).filter(
        Boolean,
      ),
    ),
  ];
  const policy = {
    '@context': [ODRL_CONTEXT, { vcard: VCARD_NS }],
    '@type': 'Offer',
    uid: ownPolicyUrl(baseUrl, tenant),
    profile: TDMREP_PROFILE,
    assigner,
    permission: [],
    prohibition: [{ action: 'tdm:mine', target: `${publicApiBase(baseUrl, tenant)}/` }],
  };
  if (notes.length > 0) policy.note = notes.join('\n');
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
