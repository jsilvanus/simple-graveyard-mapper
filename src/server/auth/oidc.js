import * as oidc from 'openid-client';

/**
 * OpenID Connect relying party (openid-client v6). Authorization code flow with
 * PKCE, state and nonce. Discovery is done once and retried after a failure.
 *
 * @param {{ config: ReturnType<typeof import('../config.js').loadConfig> }} deps
 */
export function createOidcClient({ config }) {
  const { issuer, clientId, clientSecret, groupsClaim } = config.auth.oidc;
  const redirectUri = `${config.baseUrl}/auth/callback`;
  const insecureIssuer = new URL(issuer).protocol === 'http:';

  /** @type {Promise<oidc.Configuration> | null} */
  let configuration = null;

  /** @param {oidc.Configuration} cfg */
  function prepare(cfg) {
    if (insecureIssuer) oidc.allowInsecureRequests(cfg);
    return cfg;
  }

  function getConfiguration() {
    configuration ??= oidc
      .discovery(
        new URL(issuer),
        clientId,
        undefined,
        oidc.ClientSecretPost(clientSecret),
        insecureIssuer ? { execute: [oidc.allowInsecureRequests] } : undefined,
      )
      .then(prepare)
      .catch((err) => {
        configuration = null;
        throw err;
      });
    return configuration;
  }

  return {
    /**
     * Starts a login. The returned transaction must be kept by the caller
     * (in a signed, short-lived cookie) until the callback.
     *
     * @returns {Promise<{ url: string, transaction: { state: string, nonce: string, verifier: string } }>}
     */
    async beginLogin() {
      const cfg = await getConfiguration();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const challenge = await oidc.calculatePKCECodeChallenge(verifier);
      const url = oidc.buildAuthorizationUrl(cfg, {
        redirect_uri: redirectUri,
        scope: 'openid profile email',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      return { url: url.href, transaction: { state, nonce, verifier } };
    },

    /**
     * Completes a login from the callback URL.
     *
     * @param {{
     *   currentUrl: URL,
     *   transaction: { state: string, nonce: string, verifier: string },
     * }} input currentUrl is the callback URL with its query string
     * @returns {Promise<{ sub: string, name: string, groups: unknown, idToken: string | null }>}
     */
    async completeLogin({ currentUrl, transaction }) {
      const cfg = await getConfiguration();
      const callbackUrl = new URL(redirectUri);
      callbackUrl.search = currentUrl.search;
      const tokens = await oidc.authorizationCodeGrant(cfg, callbackUrl, {
        pkceCodeVerifier: transaction.verifier,
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
      });
      const claims = tokens.claims();
      let groups = claims[groupsClaim];
      let name = claims.name ?? claims.preferred_username;
      let picture = claims.picture;
      if (
        (groups === undefined || name === undefined || picture === undefined) &&
        tokens.access_token
      ) {
        try {
          const info = await oidc.fetchUserInfo(cfg, tokens.access_token, claims.sub);
          if (groups === undefined) groups = info[groupsClaim];
          name ??= info.name ?? info.preferred_username;
          picture ??= info.picture;
        } catch {
          // UserInfo is optional; verified ID-token claims are sufficient.
        }
      }
      const pictureUrl =
        typeof picture === 'string' && /^https?:\/\//i.test(picture) ? picture : null;
      return {
        sub: String(claims.sub),
        name: typeof name === 'string' && name.length > 0 ? name : String(claims.sub),
        groups,
        idToken: tokens.id_token ?? null,
        pictureUrl,
      };
    },

    /**
     * RP-initiated logout URL, or null when the issuer has no end_session endpoint.
     *
     * @param {{ idToken: string | null }} input
     * @returns {Promise<string | null>}
     */
    async endSessionUrl({ idToken }) {
      const cfg = await getConfiguration();
      const endpoint = cfg.serverMetadata().end_session_endpoint;
      if (!endpoint) return null;
      const parameters = {
        client_id: clientId,
        post_logout_redirect_uri: `${config.baseUrl}/`,
      };
      if (idToken) parameters.id_token_hint = idToken;
      return oidc.buildEndSessionUrl(cfg, parameters).href;
    },
  };
}
