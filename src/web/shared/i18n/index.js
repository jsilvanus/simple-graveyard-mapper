// The translation entry point. Import t(), formatDate() and friends from here,
// never from the catalogues. Every catalogue has the same keys (see
// test/unit/i18n.test.js); a key missing in sv or en falls back to Finnish.
import { strings as fi } from './fi.js';
import { strings as sv } from './sv.js';
import { strings as en } from './en.js';
import { DEFAULT_LANG, SUPPORTED } from './resolve.js';

export {
  DEFAULT_LANG,
  LANG_COOKIE,
  SUPPORTED,
  langFromAcceptLanguage,
  langFromCookie,
  normalizeLang,
  parseAcceptLanguage,
  resolveLang,
} from './resolve.js';

const CATALOGUES = Object.freeze({ fi, sv, en });
const LOCALES = Object.freeze({ fi: 'fi-FI', sv: 'sv-FI', en: 'en-GB' });

/** The language of the browser page. Server rendering passes an explicit lang instead. */
let current = DEFAULT_LANG;
const warned = new Set();

/** @param {string} lang */
export function setLang(lang) {
  if (SUPPORTED.includes(lang)) current = lang;
}

/** @returns {string} */
export function getLang() {
  return current;
}

/**
 * The catalogue of a language (Finnish for an unknown one).
 * @param {string} lang
 * @returns {Record<string, string>}
 */
export function catalogue(lang) {
  return CATALOGUES[lang] ?? fi;
}

/** Logs missing keys in development only (process is absent in the browser). */
function isDevelopment() {
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}

/**
 * @param {string} key
 * @param {Record<string, string | number>} [vars]
 * @param {string} [lang]
 * @returns {string}
 */
export function t(key, vars, lang = current) {
  const cat = catalogue(lang);
  const has = (table) => Object.prototype.hasOwnProperty.call(table, key);
  if (!has(cat) && lang !== DEFAULT_LANG && isDevelopment()) {
    if (!warned.has(`${lang}:${key}`)) {
      warned.add(`${lang}:${key}`);
      console.warn(`i18n: "${key}" missing in ${lang}, using ${DEFAULT_LANG}`);
    }
  }
  const template = has(cat) ? cat[key] : has(fi) ? fi[key] : key;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

/** @param {string} key @returns {boolean} whether the Finnish catalogue defines the key */
export function hasKey(key) {
  return Object.prototype.hasOwnProperty.call(fi, key);
}

/**
 * A date as day.month.year in the language's locale.
 * @param {Date | string | number} value
 * @param {string} [lang]
 * @returns {string}
 */
/** Date and time of a value in the language's locale, to the minute. */
export function formatDateTime(value, lang = current) {
  const locale = LOCALES[lang] ?? LOCALES[DEFAULT_LANG];
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export function formatDate(value, lang = current) {
  const locale = LOCALES[lang] ?? LOCALES[DEFAULT_LANG];
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
  }).format(new Date(value));
}
