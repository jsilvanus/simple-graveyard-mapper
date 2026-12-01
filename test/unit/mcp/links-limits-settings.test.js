import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMapLink } from '../../../src/server/mcp/links.js';
import { createGrantLimiter } from '../../../src/server/mcp/rateLimits.js';
import { tdmSettingsPatchSchema } from '../../../src/server/tdm/settings.js';

describe('map links', () => {
  it('uses the instance base URL without a tenant host', () => {
    assert.equal(
      buildMapLink({
        baseUrl: 'https://sigma.example.org/',
        tenant: 'seurakunta',
        graveyard: 'pohjoinen',
        code: 'II.1.2',
      }),
      'https://sigma.example.org/m/seurakunta/pohjoinen?code=II.1.2',
    );
  });

  it('uses the tenant public base URL when set, and encodes the code', () => {
    assert.equal(
      buildMapLink({
        baseUrl: 'https://sigma.example.org',
        tenant: 'seurakunta',
        graveyard: 'pohjoinen',
        code: 'II 1/2&x',
        publicBaseUrl: 'https://kartta.example.fi/',
      }),
      'https://kartta.example.fi/m/pohjoinen?code=II%201%2F2%26x',
    );
  });
});

describe('per-grant limits', () => {
  it('allows 30 calls a minute per grant and reports the wait, independent per grant', () => {
    let now = 0;
    const limiter = createGrantLimiter({ perMinute: 30, perDay: 1000, now: () => now });
    for (let i = 0; i < 30; i++) assert.equal(limiter.take('grant-a').allowed, true);
    const denied = limiter.take('grant-a');
    assert.equal(denied.allowed, false);
    assert.ok(denied.retryAfter >= 1);
    assert.equal(limiter.take('grant-b').allowed, true);
    now += 60_000;
    assert.equal(limiter.take('grant-a').allowed, true);
  });
});

describe('tenant MCP settings validation', () => {
  it('accepts an https host, strips trailing slashes, and turns blank into null', () => {
    const ok = tdmSettingsPatchSchema.parse({
      public_base_url: 'https://kartta.example.fi/hauta/',
      mcp_enabled: true,
    });
    assert.equal(ok.public_base_url, 'https://kartta.example.fi/hauta');
    assert.equal(ok.mcp_enabled, true);
    assert.equal(tdmSettingsPatchSchema.parse({ public_base_url: '  ' }).public_base_url, null);
  });

  it('rejects http, ports, upper-case hosts and query strings', () => {
    for (const value of [
      'http://kartta.example.fi',
      'https://kartta.example.fi:8443',
      'https://Kartta.example.fi',
      'https://kartta.example.fi/?x=1',
    ]) {
      assert.equal(
        tdmSettingsPatchSchema.safeParse({ public_base_url: value }).success,
        false,
        value,
      );
    }
  });
});
