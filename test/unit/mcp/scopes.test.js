import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { discoveryDocuments } from '../../../src/server/oauth/metadata.js';
import { wwwAuthenticate } from '../../../src/server/mcp/http.js';
import { MCP_ADVERTISED_SCOPES, MCP_SCOPE } from '../../../src/server/mcp/terms.js';

const BASE = 'https://sigma.example';

describe('MCP scopes', () => {
  it('advertises only mcp without an external issuer', () => {
    const docs = discoveryDocuments(BASE);
    assert.deepEqual(docs.protectedResource.scopes_supported, ['mcp']);
    assert.deepEqual(docs.authorizationServer.scopes_supported, ['mcp']);
  });

  it('advertises openid, groups and mcp with an external issuer', () => {
    const docs = discoveryDocuments(BASE, {
      authorizationServers: ['https://tunnus.example'],
      scopes: MCP_ADVERTISED_SCOPES,
    });
    assert.deepEqual(docs.protectedResource.scopes_supported, ['openid', 'groups', 'mcp']);
  });

  it('keeps the required scope mcp', () => {
    assert.equal(MCP_SCOPE, 'mcp');
  });

  it('puts the advertised scopes in the challenge when given', () => {
    const challenge = wwwAuthenticate(BASE, undefined, 'openid groups mcp');
    assert.match(challenge, /scope="openid groups mcp"/);
    assert.doesNotMatch(challenge, /error=/);
  });

  it('keeps scope="mcp" in the challenge by default', () => {
    assert.match(wwwAuthenticate(BASE), /scope="mcp"/);
    assert.match(wwwAuthenticate(BASE, 'invalid_token'), /error="invalid_token"/);
  });
});
