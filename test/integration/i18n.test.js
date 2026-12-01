// Languages (P12e): the server picks the page language (?lang=, the cookie,
// Accept-Language), and the TDM notice comes in that language with the
// tenant-text fallback chain. Fixtures use "Example Parish" only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { withTenant } from '../../src/server/db/withTenant.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');

describe('languages (P12e)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  const s = suffix();
  const slug = `i18n-${s}`;
  /** @type {string} */
  let adminCookie;

  /** @param {string} path @param {{ cookie?: string, json?: unknown, headers?: Record<string, string> }} [options] */
  const call = (path, { cookie, json, headers = {} } = {}) =>
    fetch(`${app.base}${path}`, {
      method: json !== undefined ? 'PATCH' : 'GET',
      headers: {
        ...headers,
        ...(cookie ? { cookie } : {}),
        ...(json !== undefined ? { 'content-type': 'application/json', origin: app.base } : {}),
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
      redirect: 'manual',
    });

  before(async () => {
    const owner = ownerPool();
    await prepareDatabase(owner);
    await owner.end();
    app = await startApp();
    const made = await makeTenant(app.pool, slug, ['north']);
    const northId = made.graveyards[0].id;
    await withTenant(app.pool, made.tenant.id, async (client) => {
      await saveWorkingText(client, {
        tenantId: made.tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        svgText: validMap,
      });
      await publishWorking(client, {
        tenantId: made.tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        note: 'i18n',
      });
    });
    adminCookie = await cookieFor(app.config, app.pool, {
      sub: `i18n-admin-${s}`,
      groupRights: { [slug]: ['view', 'graves', 'admin'] },
    });
  });

  after(async () => {
    await app?.close?.();
  });

  it('renders the page in the language the request asks for', async () => {
    const sv = await call(`/m/${slug}/north`, { headers: { 'accept-language': 'sv-FI,sv;q=0.9' } });
    assert.equal(sv.status, 200);
    assert.match(await sv.text(), /<html lang="sv">/);
    assert.match(sv.headers.get('vary') ?? '', /Accept-Language/);
    assert.match(sv.headers.get('vary') ?? '', /Cookie/);
  });

  it('?lang= wins over Accept-Language and is stored in the cookie', async () => {
    const res = await call(`/m/${slug}/north?lang=en`, {
      headers: { 'accept-language': 'sv' },
    });
    assert.match(await res.text(), /<html lang="en">/);
    assert.match(res.headers.get('set-cookie') ?? '', /sigma_lang=en/);
  });

  it('the stored choice is used when there is no ?lang=', async () => {
    const res = await call(`/m/${slug}/north`, {
      headers: { 'accept-language': 'fi', cookie: 'sigma_lang=sv' },
    });
    assert.match(await res.text(), /<html lang="sv">/);
  });

  it('the public API answers the notice in the requested language', async () => {
    const sv = await (await call(`/api/public/${slug}/north/meta?lang=sv`)).json();
    assert.equal(sv.notice.lang, 'sv');
    assert.equal(
      sv.notice.text,
      'Gravuppgifterna är endast för personligt bruk. All text- och datautvinning är förbjuden.',
    );
    const en = await (
      await call(`/api/public/${slug}/north/meta`, { headers: { 'accept-language': 'en-GB' } })
    ).json();
    assert.equal(en.notice.lang, 'en');
    assert.equal(
      en.notice.text,
      'Grave data is for personal use only. Any text and data mining is forbidden.',
    );
  });

  it('tenant texts per language, with the Finnish text as the fallback', async () => {
    const res = await call(`/api/admin/t/${slug}/settings`, {
      cookie: adminCookie,
      json: {
        grave_data_notice: 'Suomalainen ilmoitus.',
        grave_data_notice_sv: 'Svensk notis.',
        grave_data_request_sv: 'Begär via {name}, {email}.',
        rights_holder_name: 'Example Parish',
        rights_holder_email: 'office@example.test',
      },
    });
    assert.equal(res.status, 200, await res.text());

    const sv = await (await call(`/api/public/${slug}/north/meta?lang=sv`)).json();
    assert.equal(sv.notice.text, 'Svensk notis.');
    assert.equal(sv.notice.request, 'Begär via Example Parish, office@example.test.');

    // English has no own text: the Finnish tenant text is used, not the generic default.
    const en = await (await call(`/api/public/${slug}/north/meta?lang=en`)).json();
    assert.equal(en.notice.text, 'Suomalainen ilmoitus.');
    assert.equal(
      en.notice.request,
      'Grave data can be requested from: Example Parish (office@example.test).',
    );
  });
});
