import { createHash, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto';
import { createServer } from 'node:http';

/**
 * Minimal OpenID Connect provider for tests: discovery, JWKS, authorization
 * (redirects straight back with a code), token (checks client secret and PKCE)
 * and userinfo. ID tokens are signed with a throwaway RSA key.
 *
 * @param {{ clientId: string, clientSecret: string, sub?: string, name?: string, picture?: string, groups?: string[], groupsInUserinfo?: boolean, userinfoFails?: boolean }} options
 */
export async function startStubIssuer(options) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'stub-key-1';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const state = {
    sub: options.sub ?? 'stub-user-1',
    name: options.name ?? 'Stub User',
    picture: options.picture,
    groups: options.groups ?? [],
    groupsInUserinfo: options.groupsInUserinfo ?? false,
    userinfoFails: options.userinfoFails ?? false,
    /** @type {Map<string, { nonce: string, challenge: string, redirectUri: string, sub: string }>} */
    codes: new Map(),
    /** @type {{ path: string, method: string, body?: string }[]} */
    requests: [],
  };
  /** @type {Map<string, string>} access token -> subject */
  const accessTokens = new Map();

  let base = '';

  function signJwt(claims) {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString(
      'base64url',
    );
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const input = `${header}.${payload}`;
    const sig = signData('sha256', Buffer.from(input), privateKey).toString('base64url');
    return `${input}.${sig}`;
  }

  function json(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    state.requests.push({ path: url.pathname, method: req.method });
    try {
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          userinfo_endpoint: `${base}/userinfo`,
          jwks_uri: `${base}/jwks`,
          end_session_endpoint: `${base}/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        });
      }
      if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });

      if (url.pathname === '/authorize') {
        const params = url.searchParams;
        if (params.get('client_id') !== options.clientId)
          return json(res, 400, { error: 'client' });
        const code = randomBytes(16).toString('base64url');
        state.codes.set(code, {
          nonce: params.get('nonce'),
          challenge: params.get('code_challenge'),
          redirectUri: params.get('redirect_uri'),
          sub: state.sub,
        });
        const back = new URL(params.get('redirect_uri'));
        back.searchParams.set('code', code);
        back.searchParams.set('state', params.get('state'));
        res.writeHead(302, { location: back.href });
        return res.end();
      }

      if (url.pathname === '/token' && req.method === 'POST') {
        const form = new URLSearchParams(await readBody(req));
        if (form.get('client_secret') !== options.clientSecret)
          return json(res, 401, { error: 'invalid_client' });
        const record = state.codes.get(form.get('code') ?? '');
        if (!record) return json(res, 400, { error: 'invalid_grant' });
        state.codes.delete(form.get('code'));
        const verifierChallenge = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        if (verifierChallenge !== record.challenge)
          return json(res, 400, { error: 'invalid_grant', error_description: 'pkce' });
        if (form.get('redirect_uri') !== record.redirectUri)
          return json(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri' });

        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: base,
          sub: record.sub,
          aud: options.clientId,
          iat: now,
          exp: now + 300,
          nonce: record.nonce,
          name: state.name,
          picture: state.picture,
        };
        if (!state.groupsInUserinfo) claims.groups = state.groups;
        const accessToken = randomBytes(16).toString('base64url');
        accessTokens.set(accessToken, record.sub);
        return json(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 300,
          id_token: signJwt(claims),
        });
      }

      if (url.pathname === '/userinfo') {
        if (state.userinfoFails) return json(res, 401, { error: 'invalid_token' });
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        const sub = accessTokens.get(token);
        if (!sub) return json(res, 401, { error: 'invalid_token' });
        const body = { sub, name: state.name };
        if (state.picture) body.picture = state.picture;
        if (state.groupsInUserinfo) body.groups = state.groups;
        return json(res, 200, body);
      }

      if (url.pathname === '/logout') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('logged out');
      }
      return json(res, 404, { error: 'not_found' });
    } catch (err) {
      return json(res, 500, { error: String(err) });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  return {
    issuer: base,
    /** @param {string[]} groups */
    setGroups(groups) {
      state.groups = groups;
    },
    /** @param {string} sub */
    setSub(sub) {
      state.sub = sub;
    },
    /** @param {string | undefined} picture */
    setPicture(picture) {
      state.picture = picture;
    },
    /** @param {boolean} fails */
    setUserinfoFailure(fails) {
      state.userinfoFails = fails;
    },
    requests: state.requests,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
