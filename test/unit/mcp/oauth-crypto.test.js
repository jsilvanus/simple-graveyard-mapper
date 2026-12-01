import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkCsrf,
  hashToken,
  issueCsrf,
  randomToken,
  verifyS256,
} from '../../../src/server/oauth/crypto.js';
import {
  isAllowedRedirectUri,
  isCimdClientId,
  isPrivateAddress,
} from '../../../src/server/oauth/cimd.js';
import { parseCimdDocument, fetchCimdMetadata } from '../../../src/server/oauth/cimd.js';
import { redirectSource } from '../../../src/server/oauth/csp.js';

// RFC 7636, appendix B.
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('PKCE (S256)', () => {
  it('accepts the RFC 7636 example pair and rejects any other verifier', () => {
    assert.equal(verifyS256(RFC_VERIFIER, RFC_CHALLENGE), true);
    assert.equal(verifyS256(`${RFC_VERIFIER}x`, RFC_CHALLENGE), false);
    assert.equal(verifyS256('short', RFC_CHALLENGE), false);
    assert.equal(verifyS256(undefined, RFC_CHALLENGE), false);
  });
});

describe('tokens', () => {
  it('stores only a 64-character SHA-256 hex digest', () => {
    const token = randomToken();
    assert.match(hashToken(token), /^[0-9a-f]{64}$/);
    assert.notEqual(hashToken(token), token);
    assert.notEqual(randomToken(), randomToken());
  });

  it('checks CSRF tokens against their binding and secret', () => {
    const csrf = issueCsrf('secret-one', 'binding-a');
    assert.equal(checkCsrf('secret-one', csrf, 'binding-a'), true);
    assert.equal(checkCsrf('secret-one', csrf, 'binding-b'), false);
    assert.equal(checkCsrf('secret-two', csrf, 'binding-a'), false);
    assert.equal(checkCsrf('secret-one', undefined, 'binding-a'), false);
  });
});

describe('CIMD client ids and redirect URIs', () => {
  it('requires an https URL with a path and no userinfo, query or fragment', () => {
    assert.equal(isCimdClientId('https://client.example.org/metadata.json'), true);
    assert.equal(isCimdClientId('http://client.example.org/metadata.json'), false);
    assert.equal(isCimdClientId('https://client.example.org/'), false);
    assert.equal(isCimdClientId('https://u:p@client.example.org/m.json'), false);
    assert.equal(isCimdClientId('https://client.example.org/m.json?x=1'), false);
    assert.equal(isCimdClientId('https://client.example.org/a/../m.json'), false);
  });

  it('allows https, and http only on localhost or 127.0.0.1 with any port', () => {
    assert.equal(isAllowedRedirectUri('https://app.example.org/cb'), true);
    assert.equal(isAllowedRedirectUri('http://127.0.0.1:53111/cb'), true);
    assert.equal(isAllowedRedirectUri('http://localhost/cb'), true);
    assert.equal(isAllowedRedirectUri('http://app.example.org/cb'), false);
    assert.equal(isAllowedRedirectUri('https://app.example.org/cb#frag'), false);
    assert.equal(isAllowedRedirectUri('not a url'), false);
  });

  it('gives the CSP source of a redirect: origin, or scheme for custom schemes', () => {
    assert.equal(redirectSource('https://app.example.org/cb'), 'https://app.example.org');
    assert.equal(redirectSource('cursor://callback'), 'cursor:');
  });
});

describe('CIMD document validation', () => {
  const id = 'https://client.example.org/m.json';
  const doc = (extra = {}) =>
    JSON.stringify({
      client_id: id,
      client_name: 'Asiakas',
      redirect_uris: ['https://client.example.org/cb'],
      ...extra,
    });

  it('accepts a matching document and keeps name and redirect URIs', () => {
    const parsed = parseCimdDocument(doc(), id);
    assert.deepEqual(parsed.redirect_uris, ['https://client.example.org/cb']);
    assert.equal(parsed.client_name, 'Asiakas');
  });

  it('rejects a client_id mismatch, bad redirect URIs and malformed JSON', () => {
    assert.throws(() =>
      parseCimdDocument(doc({ client_id: 'https://other.example.org/m.json' }), id),
    );
    assert.throws(() =>
      parseCimdDocument(doc({ redirect_uris: ['http://evil.example.org/cb'] }), id),
    );
    assert.throws(() => parseCimdDocument('{', id));
  });

  it('fetches with stubbed network, refuses private hosts and oversize bodies', async () => {
    const ok = () =>
      new Response(doc(), { status: 200, headers: { 'content-type': 'application/json' } });
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
    const privateDns = async () => [{ address: '10.0.0.5', family: 4 }];
    const meta = await fetchCimdMetadata(id, { fetchImpl: async () => ok(), resolve: publicDns });
    assert.equal(meta.client_name, 'Asiakas');
    await assert.rejects(
      fetchCimdMetadata(id, { fetchImpl: async () => ok(), resolve: privateDns }),
    );
    const big = new Response('x'.repeat(70 * 1024), { status: 200 });
    await assert.rejects(
      fetchCimdMetadata(id, { fetchImpl: async () => big, resolve: publicDns }),
      /too large/,
    );
    const redirect = () =>
      new Response(null, { status: 302, headers: { location: 'http://plain.example.org/m.json' } });
    await assert.rejects(
      fetchCimdMetadata(id, { fetchImpl: async () => redirect(), resolve: publicDns }),
    );
  });

  it('classifies private and reserved IPv4 and IPv6 addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.1.1',
      '::1',
      'fd00::1',
      'fe80::1',
    ]) {
      assert.equal(isPrivateAddress(address), true, address);
    }
    assert.equal(isPrivateAddress('93.184.216.34'), false);
  });
});
