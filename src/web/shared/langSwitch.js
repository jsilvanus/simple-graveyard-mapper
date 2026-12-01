// Browser side of the language: the stored choice, the switch control and the
// per-request ?lang= on public API calls. The server resolves the same order
// (src/web/shared/i18n/resolve.js); the browser repeats it for client-only pages.
import { LANG_COOKIE, SUPPORTED, getLang, resolveLang, setLang } from './i18n/index.js';

/** Each language named in itself. */
export const LANG_NAMES = Object.freeze({ fi: 'Suomi', sv: 'Svenska', en: 'English' });

/** Stores the visitor's choice for a year (functional cookie, SameSite=Lax). */
export function storeLang(lang) {
  try {
    document.cookie = `${LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
  } catch {
    // Cookies blocked: the ?lang= link still changes the language for this page.
  }
}

/**
 * Sets the page language from the server's choice (data-lang), or from the
 * browser's own sources. Returns the language now in use.
 *
 * @param {{ serverLang?: string | null, embedLang?: string | null }} [options]
 */
export function bootLang({ serverLang, embedLang } = {}) {
  const query = new URLSearchParams(window.location.search).get('lang');
  const lang =
    serverLang && SUPPORTED.includes(serverLang)
      ? serverLang
      : resolveLang({
          query,
          cookie: document.cookie,
          embedLang,
          acceptLanguage: (navigator.languages ?? []).join(','),
        });
  setLang(lang);
  return lang;
}

/**
 * The switch: one link per language to the same page, with ?lang= set.
 * Selecting a language stores it first, so later pages open in it too.
 *
 * @param {Document} doc
 * @returns {HTMLElement}
 */
export function langSwitchElement(doc = document) {
  const nav = doc.createElement('nav');
  nav.className = 'sm-lang';
  nav.setAttribute('aria-label', 'Kieli · Språk · Language');
  const current = getLang();
  SUPPORTED.forEach((code, index) => {
    if (index > 0) nav.append(doc.createTextNode(' | '));
    const url = new URL(window.location.href);
    url.searchParams.set('lang', code);
    const link = doc.createElement('a');
    link.href = `${url.pathname}${url.search}${url.hash}`;
    link.lang = code;
    link.hreflang = code;
    link.textContent = LANG_NAMES[code];
    if (code === current) link.setAttribute('aria-current', 'true');
    link.addEventListener('click', () => storeLang(code));
    nav.append(link);
  });
  return nav;
}

/**
 * The public API URL with the language, unless it already names one.
 * @param {string} url
 * @returns {string}
 */
export function withLang(url) {
  if (!url.includes('/api/public/')) return url;
  const full = new URL(url, window.location.href);
  if (!full.searchParams.has('lang')) full.searchParams.set('lang', getLang());
  return full.toString();
}
