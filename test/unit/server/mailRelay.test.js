import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildStaffNotice,
  inboxUrl,
  notifyStaff,
  RELAY_TIMEOUT_MS,
} from '../../../src/server/notify/mailRelay.js';

const mail = {
  relayUrl: 'https://relay.example.test/send',
  relayToken: 'relay-token-0123456789',
  from: 'sigma@example.org',
  staffNotifyEmail: 'a@example.org, b@example.org',
};

/** A request as the staff notice sees it: contact data and free text that must never leave. */
const SECRETS = [
  'omistaja-salainen@example.org',
  '+358 40 999 8888',
  'Haudan omistaja pyytää piilottamista perhesyistä',
  'II.12.7',
];

describe('staff notice payload', () => {
  it('names the graveyard and links to the inbox, with no personal data', () => {
    const payload = buildStaffNotice({
      from: mail.from,
      to: ['a@example.org'],
      graveyardName: 'Pohjoinen hautausmaa',
      kind: 'hide_request',
      inboxUrl: inboxUrl('https://sigma.example.org', 'example', 'north'),
    });
    assert.equal(payload.subject, 'Uusi pyyntö: Pohjoinen hautausmaa');
    assert.ok(
      payload.text.includes('https://sigma.example.org/admin/#/t/example/g/north/requests'),
    );
    const serialized = JSON.stringify(payload);
    for (const secret of SECRETS) assert.equal(serialized.includes(secret), false, secret);
  });

  it('rejects an unknown request kind', () => {
    assert.throws(() =>
      buildStaffNotice({ from: 'a@b.fi', to: [], graveyardName: 'x', kind: 'nope', inboxUrl: 'u' }),
    );
  });

  it('trims the base URL of trailing slashes', () => {
    assert.equal(
      inboxUrl('https://sigma.example.org/', 't', 'g'),
      'https://sigma.example.org/admin/#/t/t/g/g/requests',
    );
  });
});

describe('notifyStaff', () => {
  it('does nothing unless all four settings are present', async () => {
    let called = false;
    const fetchImpl = async () => {
      called = true;
      return new Response('', { status: 202 });
    };
    for (const missing of ['relayUrl', 'relayToken', 'from', 'staffNotifyEmail']) {
      const partial = { ...mail, [missing]: undefined };
      const sent = await notifyStaff({
        mail: partial,
        baseUrl: 'https://sigma.example.org',
        tenantSlug: 't',
        graveyardSlug: 'g',
        graveyardName: 'G',
        kind: 'error_report',
        fetchImpl,
      });
      assert.equal(sent, false, `off without ${missing}`);
    }
    assert.equal(called, false);
  });

  it('posts the payload with the bearer token and splits the recipient list', async () => {
    /** @type {{ url: string, init: RequestInit }[]} */
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return new Response('', { status: 202 });
    };
    const sent = await notifyStaff({
      mail,
      baseUrl: 'https://sigma.example.org',
      tenantSlug: 'example',
      graveyardSlug: 'north',
      graveyardName: 'North',
      kind: 'hide_request',
      fetchImpl,
    });
    assert.equal(sent, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, mail.relayUrl);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${mail.relayToken}`);
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body.to, ['a@example.org', 'b@example.org']);
    assert.equal(body.from, mail.from);
    assert.ok(calls[0].init.signal, 'carries a timeout signal');
    assert.equal(RELAY_TIMEOUT_MS, 5000);
  });

  it('logs and reports failures without throwing', async () => {
    const logged = [];
    const logger = { warn: (obj, msg) => logged.push(msg) };
    const sent = await notifyStaff({
      mail,
      baseUrl: 'https://sigma.example.org',
      tenantSlug: 't',
      graveyardSlug: 'g',
      graveyardName: 'G',
      kind: 'error_report',
      logger,
      fetchImpl: async () => {
        throw new TypeError('connect refused');
      },
    });
    assert.equal(sent, false);
    assert.equal(logged.length, 1);
  });
});
