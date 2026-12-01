// Map links for search results. A tenant with its own public host gets links
// on that host (/m/<graveyard>); otherwise the link goes through the instance
// base URL (/m/<tenant>/<graveyard>). The grave code travels as ?code=, which
// the public page highlights.

/**
 * @param {{ baseUrl: string, tenant: string, graveyard: string, code: string,
 *   publicBaseUrl?: string | null, lang?: string }} input
 * @returns {string}
 */
export function buildMapLink({ baseUrl, tenant, graveyard, code, publicBaseUrl, lang = 'fi' }) {
  // The map page takes ?lang= (the fi default stays out of the link).
  const query = `?code=${encodeURIComponent(code)}${lang === 'fi' ? '' : `&lang=${lang}`}`;
  if (publicBaseUrl) {
    return `${publicBaseUrl.replace(/\/+$/, '')}/m/${encodeURIComponent(graveyard)}${query}`;
  }
  return `${baseUrl.replace(/\/+$/, '')}/m/${encodeURIComponent(tenant)}/${encodeURIComponent(graveyard)}${query}`;
}
