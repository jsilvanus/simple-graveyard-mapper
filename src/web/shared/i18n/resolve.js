// Language detection, shared by the browser and the server. Pure functions, no
// I/O: the caller passes the raw values (query, cookie header, Accept-Language
// header, navigator.languages) and gets one supported language back.
//
// Order: ?lang= → stored choice (cookie sigma_lang) → embed attribute or host
// page <html lang> → Accept-Language / navigator.languages → fi.

/** Supported languages. Finnish is the default and the fallback everywhere. */
export const SUPPORTED = Object.freeze(['fi', 'sv', 'en']);
export const DEFAULT_LANG = 'fi';
/** The functional cookie that stores the visitor's choice (1 year, SameSite=Lax). */
export const LANG_COOKIE = 'sigma_lang';

/**
 * A language tag reduced to a supported primary subtag ('sv-FI' → 'sv'), or null.
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeLang(value) {
  if (typeof value !== 'string') return null;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  return SUPPORTED.includes(primary) ? primary : null;
}

/**
 * Accept-Language tags in preference order (highest q first, then header order).
 * Tags with q=0, invalid q values and the wildcard are dropped.
 * @param {string | null | undefined} header
 * @returns {string[]}
 */
export function parseAcceptLanguage(header) {
  if (typeof header !== 'string' || header.trim() === '') return [];
  return header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.split(';');
      const qParam = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const q = qParam === undefined ? 1 : Number(qParam.slice(2));
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((entry) => entry.tag !== '' && entry.tag !== '*' && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((entry) => entry.tag);
}

/**
 * The first supported language in an Accept-Language header, or null.
 * @param {string | null | undefined} header
 * @returns {string | null}
 */
export function langFromAcceptLanguage(header) {
  for (const tag of parseAcceptLanguage(header)) {
    const lang = normalizeLang(tag);
    if (lang) return lang;
  }
  return null;
}

/**
 * The sigma_lang value of a Cookie header, when it is a supported language.
 * @param {string | null | undefined} header
 * @returns {string | null}
 */
export function langFromCookie(header) {
  if (typeof header !== 'string') return null;
  const match = new RegExp(`(?:^|;\\s*)${LANG_COOKIE}=([a-zA-Z-]+)`).exec(header);
  return match ? normalizeLang(match[1]) : null;
}

/**
 * The language to show. Each source is optional; the first supported value wins.
 *
 * @param {{
 *   query?: unknown,
 *   cookie?: string | null,
 *   embedLang?: unknown,
 *   acceptLanguage?: string | null,
 * }} [sources]
 *   query: the ?lang= value; cookie: the Cookie header (or the bare sigma_lang
 *   value in the browser); embedLang: the embed's lang attribute or the host
 *   page's <html lang>; acceptLanguage: the Accept-Language header, or
 *   navigator.languages joined with commas.
 * @returns {string}
 */
export function resolveLang({ query, cookie, embedLang, acceptLanguage } = {}) {
  return (
    normalizeLang(query) ??
    langFromCookie(cookie) ??
    normalizeLang(embedLang) ??
    langFromAcceptLanguage(acceptLanguage) ??
    DEFAULT_LANG
  );
}
