import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapperIdentity } from '../../../src/server/mcp/mapperIdentity.js';

const ISS = 'https://tunnus.example';
const base = {
  claims: { sub: 'u1', groups: ['parish/riihimaki/sigma-map'] },
  authMode: 'oidc',
  oidcIssuer: ISS,
  mcpIssuer: ISS,
  groupsClaim: 'groups',
};

describe('mapperIdentity', () => {
  it('gives the group rights of a signed-in person', () => {
    const id = mapperIdentity(base);
    assert.equal(id.sub, 'u1');
    assert.deepEqual(id.groupRights.riihimaki, ['map']);
  });

  it('is null without a groups claim, or with a string claim', () => {
    assert.equal(mapperIdentity({ ...base, claims: { sub: 'u1' } }), null);
    assert.equal(
      mapperIdentity({ ...base, claims: { sub: 'u1', groups: 'parish/riihimaki/sigma-map' } }),
      null,
    );
  });

  it('is null for anonymous logins, agents and anon subjects', () => {
    assert.equal(mapperIdentity({ ...base, claims: { ...base.claims, anonymous: true } }), null);
    assert.equal(mapperIdentity({ ...base, claims: { ...base.claims, amr: ['anonymous'] } }), null);
    assert.equal(mapperIdentity({ ...base, claims: { ...base.claims, sub: 'anon:1' } }), null);
    assert.equal(
      mapperIdentity({ ...base, claims: { ...base.claims, account_type: 'agent' } }),
      null,
    );
  });

  it('is null when web sign-in does not use OIDC, or the issuers differ', () => {
    assert.equal(mapperIdentity({ ...base, authMode: 'dev' }), null);
    assert.equal(mapperIdentity({ ...base, mcpIssuer: 'https://other.example' }), null);
    assert.equal(mapperIdentity({ ...base, mcpIssuer: undefined }), null);
  });

  it('ignores a trailing slash on either issuer', () => {
    assert.ok(mapperIdentity({ ...base, mcpIssuer: `${ISS}/` }));
    assert.ok(mapperIdentity({ ...base, oidcIssuer: `${ISS}/` }));
  });
});
