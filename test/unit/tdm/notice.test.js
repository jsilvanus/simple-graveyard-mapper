import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildOdrlPolicy,
  buildTdmRep,
  fillRequestTemplate,
  ownPolicyUrl,
  policyUrl,
  requestSentence,
  resolveNotice,
} from '../../../src/server/tdm/notice.js';
import { pickSettings, tdmSettingsPatchSchema } from '../../../src/server/tdm/settings.js';

const BASE = 'https://graves.example.test';
const TENANT = 'example-parish';

describe('resolveNotice', () => {
  it('uses the generic notice and no request sentence for a tenant without settings', () => {
    const notice = resolveNotice({ baseUrl: BASE, tenant: TENANT, rights: null });
    assert.deepEqual(notice, {
      tdm_reservation: 1,
      tdm_policy: ownPolicyUrl(BASE, TENANT),
      text: 'Hautatiedot ovat vain henkilökohtaiseen käyttöön. Kaikenlainen teksti- ja tiedonlouhinta on kielletty.',
      request: null,
      email: null,
      lang: 'fi',
    });
  });

  it('treats blank settings as unset', () => {
    const notice = resolveNotice({
      baseUrl: BASE,
      tenant: TENANT,
      rights: { grave_data_notice: '   ', rights_holder_email: '', rights_holder_name: null },
    });
    assert.equal(notice.text.startsWith('Hautatiedot ovat'), true);
    assert.equal(notice.request, null);
    assert.equal(notice.email, null);
  });

  it('shows the tenant texts verbatim', () => {
    const text = 'Tämä on <b>oma</b> teksti & "lainaus".';
    const notice = resolveNotice({
      baseUrl: BASE,
      tenant: TENANT,
      rights: { grave_data_notice: text, grave_data_request: 'Pyydä kirjallisesti.' },
    });
    assert.equal(notice.text, text);
    assert.equal(notice.request, 'Pyydä kirjallisesti.');
  });

  it('points the policy at the tenant URL when one is set', () => {
    const custom = 'https://policies.example.test/tdm.json';
    const notice = resolveNotice({
      baseUrl: BASE,
      tenant: TENANT,
      rights: { tdm_policy_url: custom },
    });
    assert.equal(notice.tdm_policy, custom);
    assert.equal(
      resolveNotice({ baseUrl: BASE, tenant: TENANT, rights: null }).tdm_policy,
      ownPolicyUrl(BASE, TENANT),
    );
  });
});

describe('request sentence', () => {
  it('uses the generic sentence when a name and an email are set', () => {
    assert.equal(
      requestSentence({ name: 'Kanslia', email: 'kanslia@example.test', template: null }),
      'Hautatietoja voi pyytää: Kanslia (kanslia@example.test).',
    );
  });

  it('shortens the generic sentence to the one value that is set', () => {
    assert.equal(
      requestSentence({ name: 'Kanslia', email: null, template: null }),
      'Hautatietoja voi pyytää: Kanslia.',
    );
    assert.equal(
      requestSentence({ name: null, email: 'kanslia@example.test', template: null }),
      'Hautatietoja voi pyytää: kanslia@example.test.',
    );
  });

  it('returns no sentence when neither name nor email is set', () => {
    assert.equal(requestSentence({ name: null, email: null, template: null }), null);
  });

  it('fills the placeholders of a tenant template with plain values', () => {
    assert.equal(
      requestSentence({
        name: 'Kanslia',
        email: 'kanslia@example.test',
        template: 'Ota yhteyttä {name}, {email}.',
      }),
      'Ota yhteyttä Kanslia, kanslia@example.test.',
    );
  });

  it('leaves a placeholder without a value empty', () => {
    assert.equal(
      fillRequestTemplate('Ota yhteyttä {name} {email}.', { name: null, email: 'a@b.test' }),
      'Ota yhteyttä  a@b.test.',
    );
  });
});

describe('ODRL policy', () => {
  it('has the TDMRep profile, one prohibition and no permission', () => {
    const policy = buildOdrlPolicy({ baseUrl: BASE, tenant: TENANT, tenantName: 'Example Parish' });
    assert.equal(policy['@type'], 'Offer');
    assert.equal(policy.uid, ownPolicyUrl(BASE, TENANT));
    assert.equal(policy.profile, 'http://www.w3.org/ns/tdmrep');
    assert.deepEqual(policy.permission, []);
    assert.deepEqual(policy.prohibition, [
      { action: 'tdm:mine', target: `${BASE}/api/public/${TENANT}/` },
    ]);
    assert.equal(policy['@context'][0], 'http://www.w3.org/ns/odrl.jsonld');
  });

  it('names the tenant as assigner when no rights holder is set, and has no email', () => {
    const policy = buildOdrlPolicy({ baseUrl: BASE, tenant: TENANT, tenantName: 'Example Parish' });
    assert.deepEqual(policy.assigner, { name: 'Example Parish' });
    assert.equal('note' in policy, false);
  });

  it('adds the rights holder, its email and the request note when set', () => {
    const policy = buildOdrlPolicy({
      baseUrl: BASE,
      tenant: TENANT,
      tenantName: 'Example Parish',
      rights: {
        rights_holder_name: 'Example Rights Office',
        rights_holder_email: 'rights@example.test',
        grave_data_request: 'Pyydä {email}.',
      },
    });
    assert.deepEqual(policy.assigner, {
      name: 'Example Rights Office',
      'vcard:hasEmail': 'mailto:rights@example.test',
    });
    assert.equal(policy.note, 'Pyydä rights@example.test.');
    assert.equal(policy['@context'][1]['vcard'], 'http://www.w3.org/2006/vcard/ns#');
  });
});

describe('TDMRep document', () => {
  const tenants = [
    { tenant_slug: 'alpha', tdm_policy_url: null },
    { tenant_slug: 'beta', tdm_policy_url: 'https://policies.example.test/beta.json' },
  ];

  it('has three entries per tenant and a catch-all last, at the host root', () => {
    const entries = buildTdmRep({ baseUrl: BASE, tenants });
    assert.equal(entries.length, 2 * 3 + 1);
    assert.deepEqual(entries[0], {
      location: '/api/public/alpha/*',
      'tdm-reservation': 1,
      'tdm-policy': ownPolicyUrl(BASE, 'alpha'),
    });
    assert.deepEqual(
      entries.slice(0, 3).map((entry) => entry.location),
      ['/api/public/alpha/*', '/m/alpha/*', '/s/alpha/*'],
    );
    assert.deepEqual(entries.at(-1), { location: '/*', 'tdm-reservation': 1 });
  });

  it('uses the tenant policy URL for every entry of a tenant with its own URL', () => {
    const entries = buildTdmRep({ baseUrl: BASE, tenants });
    const beta = entries.filter((entry) => String(entry.location).includes('/beta/'));
    assert.equal(beta.length, 3);
    for (const entry of beta) {
      assert.equal(entry['tdm-policy'], 'https://policies.example.test/beta.json');
    }
  });

  it('keeps a path prefix from BASE_URL and drops a trailing slash', () => {
    const entries = buildTdmRep({ baseUrl: `${BASE}/sigma/`, tenants: [tenants[0]] });
    assert.equal(entries[0].location, '/sigma/api/public/alpha/*');
    assert.equal(entries.at(-1).location, '/sigma/*');
  });

  it('lists only the catch-all when there are no tenants', () => {
    assert.deepEqual(buildTdmRep({ baseUrl: BASE, tenants: [] }), [
      { location: '/*', 'tdm-reservation': 1 },
    ]);
  });
});

describe('policyUrl', () => {
  it('prefers a non-empty custom URL', () => {
    assert.equal(
      policyUrl({ baseUrl: BASE, tenant: TENANT, customUrl: 'https://x.example.test/p' }),
      'https://x.example.test/p',
    );
    assert.equal(
      policyUrl({ baseUrl: BASE, tenant: TENANT, customUrl: null }),
      ownPolicyUrl(BASE, TENANT),
    );
  });
});

describe('settings validation', () => {
  it('turns blank text into null and keeps other text as given', () => {
    const body = tdmSettingsPatchSchema.parse({
      rights_holder_name: '  ',
      grave_data_notice: 'Oma ilmoitus.  ',
    });
    assert.equal(body.rights_holder_name, null);
    assert.equal(body.grave_data_notice, 'Oma ilmoitus.  ');
  });

  it('accepts null to clear a field', () => {
    assert.deepEqual(tdmSettingsPatchSchema.parse({ tdm_policy_url: null }), {
      tdm_policy_url: null,
    });
  });

  it('refuses an empty change, a bad email, a non-https URL and long text', () => {
    assert.equal(tdmSettingsPatchSchema.safeParse({}).success, false);
    assert.equal(
      tdmSettingsPatchSchema.safeParse({ rights_holder_email: 'not-an-email' }).success,
      false,
    );
    assert.equal(
      tdmSettingsPatchSchema.safeParse({ tdm_policy_url: 'http://x.test/p' }).success,
      false,
    );
    assert.equal(
      tdmSettingsPatchSchema.safeParse({ grave_data_notice: 'x'.repeat(1001) }).success,
      false,
    );
    assert.equal(
      tdmSettingsPatchSchema.safeParse({ grave_data_request: 'x'.repeat(1000) }).success,
      true,
    );
  });

  it('reads every settings field as null when the row is missing', () => {
    assert.deepEqual(pickSettings(undefined), {
      rights_holder_name: null,
      rights_holder_email: null,
      tdm_policy_url: null,
      grave_data_notice: null,
      grave_data_request: null,
      grave_data_notice_sv: null,
      grave_data_notice_en: null,
      grave_data_request_sv: null,
      grave_data_request_en: null,
      mcp_enabled: null,
      public_base_url: null,
      ai_mapping_enabled: null,
    });
  });
});
