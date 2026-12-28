import { MCP_ADVERTISED_SCOPES } from '../mcp/terms.js';
// The OAuth 2.1 authorization server of the public MCP resource. There are no
// user accounts: a consent page shows the terms, and an accepted consent
// creates a grant. Flow: GET /oauth/authorize (validate, show consent), POST
// /oauth/authorize (accept or deny, issue a code), POST /oauth/token (PKCE
// check, tokens), POST /oauth/revoke, POST /oauth/register (RFC 7591).
import express, { Router } from 'express';
import { rateLimit } from '../middleware/rateLimit.js';
import { DEFAULT_LANG, t } from '../../web/shared/i18n/index.js';
import { applyLangChoice, requestLang } from '../i18n/request.js';
import { langSwitchHtml } from '../i18n/switch.js';
import { checkCsrf, issueCsrf, newDcrClientId, randomToken, verifyS256 } from './crypto.js';
import { fetchCimdMetadata, isAllowedRedirectUri, isCimdClientId } from './cimd.js';
import { consentCsp, escapeHtml, redirectSource } from './csp.js';
import {
  consumeAuthCode,
  createGrant,
  findClient,
  insertDcrClient,
  issueTokens,
  revokeByToken,
  rotateRefreshToken,
  saveAuthCode,
  upsertClient,
} from './store.js';
import { discoveryDocuments } from './metadata.js';
import { AUTH_CODE_TTL_MS, MCP_TERMS_VERSION } from '../mcp/terms.js';

/** A request the server refuses before any redirect to the client. */
class OAuthRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OAuthRequestError';
  }
}

/**
 * Checks an authorization request and resolves its client. Throws
 * OAuthRequestError for anything wrong.
 * @param {{ pool: import('pg').Pool, baseUrl: string, query: Record<string, unknown>,
 *   fetchClient?: typeof fetchCimdMetadata }} input
 */
export async function validateAuthorizeRequest({
  pool,
  baseUrl,
  query,
  fetchClient = fetchCimdMetadata,
}) {
  const str = (key) =>
    typeof query[key] === 'string' ? /** @type {string} */ (query[key]) : undefined;
  const clientId = str('client_id');
  const redirectUri = str('redirect_uri');
  const challenge = str('code_challenge');
  if (str('response_type') !== 'code') throw new OAuthRequestError('unsupported response_type');
  if (!clientId || !redirectUri || !challenge) throw new OAuthRequestError('missing parameters');
  if (str('code_challenge_method') !== 'S256') throw new OAuthRequestError('PKCE S256 is required');
  if (challenge.length < 43 || challenge.length > 128)
    throw new OAuthRequestError('invalid code_challenge');
  if (str('resource') !== undefined && str('resource') !== `${baseUrl}/mcp`) {
    throw new OAuthRequestError('invalid resource');
  }

  let client;
  if (isCimdClientId(clientId)) {
    let metadata;
    try {
      metadata = await fetchClient(clientId);
    } catch {
      throw new OAuthRequestError('client metadata unavailable');
    }
    client = {
      client_id: clientId,
      client_name: metadata.client_name,
      redirect_uris: metadata.redirect_uris,
      kind: 'cimd',
    };
  } else {
    client = await findClient(pool, clientId);
    if (!client) throw new OAuthRequestError('unknown client');
  }
  if (!client.redirect_uris.includes(redirectUri))
    throw new OAuthRequestError('redirect_uri not registered');
  return {
    client,
    redirectUri,
    challenge,
    state: str('state'),
  };
}

/** @param {string} title @param {string} body */
function page(title, body, lang = DEFAULT_LANG) {
  return [
    '<!doctype html>',
    `<html lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    '<style>body{font-family:system-ui,sans-serif;margin:0;padding:2rem 1rem;background:#f6f7f9;color:#1b1f23}main{max-width:36rem;margin:0 auto;background:#fff;padding:1.5rem;border-radius:10px;line-height:1.5}button{padding:.6rem 1rem;border-radius:6px;border:0;cursor:pointer;margin-right:.5rem}.primary{background:#1f4e79;color:#fff}.secondary{background:#e5e7eb}.error{color:#b00020}</style>',
    '</head>',
    `<body><main>${body}</main></body>`,
    '</html>',
  ].join('\n');
}

/**
 * Consent page. The OAuth parameters travel in one hidden field, and the CSRF
 * token is bound to that field, so the form cannot be replayed with other
 * parameters.
 */
function consentPage({ oauth, csrf, clientName, error, lang = DEFAULT_LANG, switchHtml = '' }) {
  return page(
    t('mcp.consent.title', undefined, lang),
    switchHtml +
      `<h1>${escapeHtml(t('mcp.consent.heading', undefined, lang))}</h1>` +
      `<p>${escapeHtml(t('mcp.consent.intro', { client: clientName }, lang))}</p>` +
      `<p>${escapeHtml(t('mcp.consent.terms', undefined, lang))}</p>` +
      (error ? `<p class="error">${escapeHtml(error)}</p>` : '') +
      '<form method="post" action="/oauth/authorize">' +
      `<input type="hidden" name="oauth" value="${escapeHtml(oauth)}">` +
      `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">` +
      `<label><input type="checkbox" name="accept" value="on"> ${escapeHtml(t('mcp.consent.accept', undefined, lang))}</label>` +
      '<div style="margin-top:1rem">' +
      `<button class="primary" type="submit" name="action" value="approve">${escapeHtml(t('mcp.consent.approve', undefined, lang))}</button>` +
      `<button class="secondary" type="submit" name="action" value="deny">${escapeHtml(t('mcp.consent.deny', undefined, lang))}</button>` +
      '</div></form>',
    lang,
  );
}

function sendHtml(res, html, { status = 200, formAction = [] } = {}) {
  res.status(status);
  res.set('Content-Security-Policy', consentCsp(formAction));
  res.set('Cache-Control', 'no-store');
  res.type('html').send(html);
}

/** The OAuth parameters as one URL-safe string, carried in the consent form. */
function encodeOAuth(query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string') params.set(key, value);
  }
  return Buffer.from(params.toString()).toString('base64url');
}

function decodeOAuth(value) {
  return Object.fromEntries(new URLSearchParams(Buffer.from(value, 'base64url').toString('utf8')));
}

/**
 * @param {{ pool: import('pg').Pool, baseUrl: string, secret: string,
 *   fetchClient?: typeof fetchCimdMetadata, limits?: { capacity: number, windowMs: number } }} deps
 * @returns {import('express').Router}
 */
export function createOAuthRouter({
  pool,
  baseUrl,
  secret,
  fetchClient = fetchCimdMetadata,
  limits = { capacity: 30, windowMs: 60_000 },
}) {
  const router = Router();
  // Per client IP, on /oauth only: the MCP endpoint has its own per-grant limits.
  router.use('/oauth', rateLimit({ ...limits, key: (req) => req.ip }));
  const formParser = express.urlencoded({ extended: false, limit: '16kb' });

  const origin = (req) => req.headers.origin;
  const sameOrigin = (req) => {
    const value = origin(req);
    return value === undefined || value === new URL(baseUrl).origin;
  };

  const invalid = (res) => {
    const lang = requestLang(res.req);
    return sendHtml(
      res,
      page(
        t('error', undefined, lang),
        `<h1>${escapeHtml(t('mcp.consent.invalid', undefined, lang))}</h1>`,
        lang,
      ),
      { status: 400 },
    );
  };

  router.get('/oauth/authorize', async (req, res, next) => {
    try {
      const validated = await validateAuthorizeRequest({
        pool,
        baseUrl,
        query: req.query,
        fetchClient,
      });
      const oauth = encodeOAuth(req.query);
      const lang = requestLang(req);
      applyLangChoice(req, res);
      sendHtml(
        res,
        consentPage({
          oauth,
          csrf: issueCsrf(secret, oauth),
          lang,
          switchHtml: langSwitchHtml({ lang, path: req.originalUrl }),
          clientName:
            validated.client.client_name || t('mcp.consent.unknownClient', undefined, lang),
        }),
        { formAction: [redirectSource(validated.redirectUri)] },
      );
    } catch (err) {
      if (err instanceof OAuthRequestError) return invalid(res);
      next(err);
    }
  });

  router.post('/oauth/authorize', formParser, async (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (!sameOrigin(req) || typeof body.oauth !== 'string') return invalid(res);
      if (!checkCsrf(secret, body.csrf, body.oauth)) return invalid(res);

      const query = decodeOAuth(body.oauth);
      const validated = await validateAuthorizeRequest({ pool, baseUrl, query, fetchClient });
      const target = new URL(validated.redirectUri);
      if (validated.state) target.searchParams.set('state', validated.state);
      target.searchParams.set('iss', baseUrl);

      if (body.action !== 'approve') {
        target.searchParams.set('error', 'access_denied');
        return res.redirect(target.toString());
      }
      if (body.accept !== 'on') {
        const oauth = body.oauth;
        const lang = requestLang(req);
        return sendHtml(
          res,
          consentPage({
            oauth,
            csrf: issueCsrf(secret, oauth),
            lang,
            clientName:
              validated.client.client_name || t('mcp.consent.unknownClient', undefined, lang),
            error: t('mcp.consent.mustAccept', undefined, lang),
          }),
          { status: 400, formAction: [redirectSource(validated.redirectUri)] },
        );
      }

      if (validated.client.kind === 'cimd') {
        await upsertClient(pool, validated.client);
      }
      const grantId = await createGrant(pool, {
        clientId: validated.client.client_id,
        termsVersion: MCP_TERMS_VERSION,
      });
      const code = randomToken();
      await saveAuthCode(pool, {
        code,
        grantId,
        clientId: validated.client.client_id,
        redirectUri: validated.redirectUri,
        codeChallenge: validated.challenge,
        ttlMs: AUTH_CODE_TTL_MS,
      });
      target.searchParams.set('code', code);
      return res.redirect(target.toString());
    } catch (err) {
      if (err instanceof OAuthRequestError) return invalid(res);
      next(err);
    }
  });

  router.post('/oauth/token', formParser, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
      const body = req.body ?? {};
      if (body.grant_type === 'authorization_code') {
        const row = typeof body.code === 'string' ? await consumeAuthCode(pool, body.code) : null;
        if (
          !row ||
          body.client_id !== row.client_id ||
          body.redirect_uri !== row.redirect_uri ||
          !verifyS256(body.code_verifier, row.code_challenge)
        ) {
          return res.status(400).json({ error: 'invalid_grant' });
        }
        return res.json(await issueTokens(pool, row.grant_id));
      }
      if (body.grant_type === 'refresh_token') {
        const grant =
          typeof body.refresh_token === 'string'
            ? await rotateRefreshToken(pool, body.refresh_token, body.client_id)
            : null;
        if (!grant) return res.status(400).json({ error: 'invalid_grant' });
        return res.json(await issueTokens(pool, grant.grant_id));
      }
      return res.status(400).json({ error: 'unsupported_grant_type' });
    } catch (err) {
      next(err);
    }
  });

  router.post('/oauth/revoke', formParser, async (req, res, next) => {
    try {
      if (typeof req.body?.token === 'string') await revokeByToken(pool, req.body.token);
      res.status(200).json({});
    } catch (err) {
      next(err);
    }
  });

  // Dynamic client registration. Public clients only (no secret).
  router.post('/oauth/register', async (req, res, next) => {
    try {
      const body = req.body ?? {};
      const uris = body.redirect_uris;
      if (
        !Array.isArray(uris) ||
        uris.length === 0 ||
        uris.length > 10 ||
        !uris.every(isAllowedRedirectUri)
      ) {
        return res.status(400).json({ error: 'invalid_redirect_uri' });
      }
      if (
        body.token_endpoint_auth_method !== undefined &&
        body.token_endpoint_auth_method !== 'none'
      ) {
        return res.status(400).json({ error: 'invalid_client_metadata' });
      }
      const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 200) : '';
      const clientId = newDcrClientId();
      await insertDcrClient(pool, {
        client_id: clientId,
        client_name: clientName,
        redirect_uris: uris,
      });
      return res.status(201).json({
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: clientName,
        redirect_uris: uris,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

/** Discovery routes for the MCP resource and (in local OAuth mode) the authorization server. */
export function createDiscoveryRouter({ baseUrl, oauthIssuer }) {
  const router = Router();
  const docs = discoveryDocuments(baseUrl, {
    authorizationServers: [oauthIssuer ?? baseUrl],
    scopes: oauthIssuer ? MCP_ADVERTISED_SCOPES : ['mcp'],
  });
  const send = (doc) => (_req, res) => res.set('Cache-Control', 'public, max-age=3600').json(doc);
  router.get('/.well-known/oauth-protected-resource', send(docs.protectedResource));
  router.get('/.well-known/oauth-protected-resource/mcp', send(docs.protectedResource));
  if (!oauthIssuer) {
    router.get('/.well-known/oauth-authorization-server', send(docs.authorizationServer));
  }
  return router;
}
