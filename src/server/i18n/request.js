// Per-request language on the server: ?lang= (and a stored choice in the
// sigma_lang cookie) from the request, else Accept-Language, else Finnish.
import { LANG_COOKIE, normalizeLang, resolveLang } from '../../web/shared/i18n/index.js';

/** One year, in milliseconds (the cookie is functional only, no consent needed). */
export const LANG_COOKIE_MAX_AGE_MS = 365 * 24 * 3600 * 1000;

/**
 * The language a request asks for.
 * @param {import('express').Request} req
 * @returns {string}
 */
export function requestLang(req) {
  return resolveLang({
    query: req.query?.lang,
    cookie: req.headers?.cookie,
    acceptLanguage: req.headers?.['accept-language'],
  });
}

/**
 * Stores a valid ?lang= as the visitor's choice and marks the response as
 * depending on the language headers and the cookie (caches must split on them).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export function applyLangChoice(req, res) {
  const chosen = normalizeLang(req.query?.lang);
  if (chosen) {
    res.cookie(LANG_COOKIE, chosen, {
      maxAge: LANG_COOKIE_MAX_AGE_MS,
      sameSite: 'lax',
      path: '/',
      httpOnly: false,
    });
  }
  res.vary('Accept-Language');
  res.vary('Cookie');
}
