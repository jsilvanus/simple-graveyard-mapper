// The language switch as HTML, for the server-rendered consent page. The
// browser pages build the same switch with the DOM (src/web/shared/langSwitch.js).
import { SUPPORTED } from '../../web/shared/i18n/index.js';

/** Each language named in itself, so a visitor finds their own. */
export const LANG_NAMES = Object.freeze({ fi: 'Suomi', sv: 'Svenska', en: 'English' });

/** @param {string} value */
const attr = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Links to the same page in each language. `path` is the request URL (path and
 * query); only its lang parameter changes.
 * @param {{ lang: string, path: string }} options
 * @returns {string}
 */
export function langSwitchHtml({ lang, path }) {
  const links = SUPPORTED.map((code) => {
    const url = new URL(path, 'http://sigma.invalid');
    url.searchParams.set('lang', code);
    const href = `${url.pathname}${url.search}`;
    const current = code === lang ? ' aria-current="true"' : '';
    return `<a href="${attr(href)}" lang="${code}" hreflang="${code}"${current}>${LANG_NAMES[code]}</a>`;
  });
  return `<nav class="sm-lang" aria-label="Kieli · Språk · Language">${links.join(' | ')}</nav>`;
}
