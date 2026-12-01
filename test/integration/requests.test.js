import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');
const CORS_ORIGIN = 'https://embed.example.test';
const REASON = 'Perheen pyyntö: haudan piilottaminen toivotaan.';
const EMAIL = 'omistaja-req@example.org';
const PHONE = '+358 40 555 0101';

describe('owner hide requests and error reports (P10)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `req-${s}`;
  /** @type {Record<string, string>} */
  const cookies = {};
  /** @type {{ id: string }} */
  let tenant;
  /** @type {string} */
  let northId;
  const pub = `/api/public/${tenantSlug}/north`;

  /** @param {string} method @param {string} path @param {{ cookie?: string, json?: unknown, origin?: string, headers?: Record<string, string> }} [options]> */
  async function call(method, path, { cookie, json, origin, headers = {} } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (origin) h.origin = origin;
    if (json !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(`${app.base}${path}`, {
      method,
      headers: h,
      body: json !== undefined ? JSON.stringify(json) : undefined,
      redirect: 'manual',
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  }

  /** @param {string} sql @param {unknown[]} params */
  const q = (sql, params = []) => owner.query(sql, params).then((r) => r.rows);

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { CORS_ORIGINS: CORS_ORIGIN } });
    const made = await makeTenant(app.pool, tenantSlug, ['north']);
    tenant = made.tenant;
    northId = made.graveyards[0].id;

    await withTenant(app.pool, tenant.id, async (client) => {
      await saveWorkingText(client, {
        tenantId: tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        svgText: validMap,
      });
      await publishWorking(client, {
        tenantId: tenant.id,
        graveyardId: northId,
        userSub: 'integration',
        note: 'test',
      });
    });

    // Graves: a place with no slot (covers both slots), one slot, and an unrelated place.
    const graves = [
      ['Kohde Yleinen', 'II.12.7', 'II', 12, 7, null],
      ['Kohde Paikka a', 'II.12.7.a', 'II', 12, 7, 'a'],
      ['Kohde Paikka b', 'II.12.7.b', 'II', 12, 7, 'b'],
      ['Kohde Muu', 'II.12.8', 'II', 12, 8, null],
    ];
    for (const [name, code, section, line, place, slot] of graves) {
      await owner.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, slot, name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tenant.id, northId, code, section, line, place, slot, name],
      );
    }

    const users = {
      inbox: { sub: `inbox-${s}`, groupRights: { [tenantSlug]: ['view', 'requests'] } },
      graves: { sub: `graves-${s}`, groupRights: { [tenantSlug]: ['view', 'graves'] } },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  describe('public submissions', () => {
    it('answers 202 with an empty body and stores the hide request', async () => {
      const res = await call('POST', `${pub}/hide-requests`, {
        json: { grave_code: 'II.12.8', reason: REASON, contact_email: EMAIL, contact_phone: PHONE },
      });
      assert.equal(res.status, 202);
      assert.deepEqual(res.body, {});
      const rows = await q(
        'SELECT status, contact_email, contact_phone, grave_code FROM hide_requests WHERE tenant_id = $1',
        [tenant.id],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, 'open');
      assert.equal(rows[0].contact_email, EMAIL);
      assert.equal(rows[0].grave_code, 'II.12.8');
    });

    it('stores nothing and still answers 202 when the honeypot is filled', async () => {
      const before = (
        await q('SELECT count(*)::int AS n FROM hide_requests WHERE tenant_id = $1', [tenant.id])
      )[0].n;
      const res = await call('POST', `${pub}/hide-requests`, {
        json: {
          grave_code: 'II.12.8',
          reason: REASON,
          contact_email: 'bot@example.org',
          website: 'http://spam.example',
        },
      });
      assert.equal(res.status, 202);
      const after = (
        await q('SELECT count(*)::int AS n FROM hide_requests WHERE tenant_id = $1', [tenant.id])
      )[0].n;
      assert.equal(after, before);
    });

    it('refuses an invalid email, a bad grave code and an unknown graveyard', async () => {
      const bad = await call('POST', `${pub}/hide-requests`, {
        json: { grave_code: 'II.12.8', reason: REASON, contact_email: 'nope' },
      });
      assert.equal(bad.status, 400);
      const badCode = await call('POST', `${pub}/hide-requests`, {
        json: { grave_code: 'ei koodi', reason: REASON, contact_email: EMAIL },
      });
      assert.equal(badCode.status, 400);
      const missing = await call('POST', `/api/public/${tenantSlug}/nowhere/hide-requests`, {
        json: { grave_code: 'II.12.8', reason: REASON, contact_email: EMAIL },
      });
      assert.equal(missing.status, 404);
    });

    it('does not reveal whether a grave code exists', async () => {
      const res = await call('POST', `${pub}/hide-requests`, {
        json: { grave_code: 'XX.99.99', reason: REASON, contact_email: EMAIL },
      });
      assert.equal(res.status, 202);
    });

    it('stores an error report with a location and no grave code', async () => {
      const res = await call('POST', `${pub}/error-reports`, {
        json: { message: 'Rivi puuttuu kartalta.', location: { x: 120, y: 88 } },
      });
      assert.equal(res.status, 202);
      const rows = await q(
        'SELECT grave_code, location, status FROM error_reports WHERE tenant_id = $1',
        [tenant.id],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].grave_code, null);
      assert.deepEqual(rows[0].location, { x: 120, y: 88 });
      assert.equal(rows[0].status, 'open');
    });

    it('answers the CORS preflight for an allowed origin only', async () => {
      const ok = await call('OPTIONS', `${pub}/hide-requests`, {
        origin: CORS_ORIGIN,
        headers: { 'access-control-request-method': 'POST' },
      });
      assert.equal(ok.status, 204);
      assert.equal(ok.headers.get('access-control-allow-origin'), CORS_ORIGIN);
      assert.match(ok.headers.get('access-control-allow-methods') ?? '', /POST/);
      const other = await call('OPTIONS', `${pub}/hide-requests`, {
        origin: 'https://evil.example',
      });
      assert.equal(other.headers.get('access-control-allow-origin'), null);
    });
  });

  /** Inserts an open request directly, for the cases that need one. */
  async function openRequest(code, reason = REASON) {
    const [row] = await q(
      `INSERT INTO hide_requests (tenant_id, graveyard_id, grave_code, reason, contact_email)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenant.id, northId, code, reason, EMAIL],
    );
    return row.id;
  }

  /** @param {string} id @param {Record<string, unknown>} json */
  const decide = (id, json, cookie = cookies.inbox) =>
    call('PATCH', `/api/admin/t/${tenantSlug}/g/north/hide-requests/${id}`, {
      cookie,
      json,
      origin: app.base,
    });

  describe('staff inbox', () => {
    it('shows contact data only to the requests right', async () => {
      const inbox = await call(
        'GET',
        `/api/admin/t/${tenantSlug}/g/north/hide-requests?status=all`,
        {
          cookie: cookies.inbox,
        },
      );
      assert.equal(inbox.status, 200);
      assert.ok(inbox.body.requests.some((r) => r.contact_email === EMAIL));

      const graves = await call('GET', `/api/admin/t/${tenantSlug}/g/north/hide-requests`, {
        cookie: cookies.graves,
      });
      assert.equal(graves.status, 403);
    });

    it('rejects an unknown status filter', async () => {
      const res = await call(
        'GET',
        `/api/admin/t/${tenantSlug}/g/north/hide-requests?status=bogus`,
        {
          cookie: cookies.inbox,
        },
      );
      assert.equal(res.status, 400);
    });

    it('accepting a code hides the grave with that exact code', async () => {
      const [row] = await q(
        "SELECT id FROM hide_requests WHERE tenant_id = $1 AND grave_code = 'II.12.8' AND status = 'open'",
        [tenant.id],
      );
      const res = await decide(row.id, {
        decision: 'accept',
        verification: 'verified_by_phone',
        note: 'soitettu',
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.hidden, 1);
      assert.equal(res.body.request.status, 'accepted');
      const hidden = await q(
        "SELECT grave_code FROM graves WHERE graveyard_id = $1 AND status = 'hidden'",
        [northId],
      );
      assert.deepEqual(
        hidden.map((g) => g.grave_code),
        ['II.12.8'],
      );
    });

    it('a slot code hides only its own slot', async () => {
      const id = await openRequest('II.12.7.a');
      const res = await decide(id, { decision: 'accept', verification: 'verified_in_person' });
      assert.equal(res.status, 200);
      assert.equal(res.body.hidden, 1);
      const active = await q(
        "SELECT grave_code FROM graves WHERE graveyard_id = $1 AND status = 'active' AND grave_code LIKE 'II.12.7%' ORDER BY grave_code",
        [northId],
      );
      assert.deepEqual(
        active.map((g) => g.grave_code),
        ['II.12.7', 'II.12.7.b'],
      );
    });

    it('declining leaves the graves active and closes the request', async () => {
      const id = await openRequest('II.12.7.b');
      const res = await decide(id, { decision: 'decline' });
      assert.equal(res.status, 200);
      assert.equal(res.body.request.status, 'declined');
      assert.equal(res.body.hidden, 0);
      const active = await q(
        "SELECT count(*)::int AS n FROM graves WHERE graveyard_id = $1 AND grave_code = 'II.12.7.b' AND status = 'active'",
        [northId],
      );
      assert.equal(active[0].n, 1);
    });

    it('a code without a slot covers the slots that are still active', async () => {
      const id = await openRequest('II.12.7');
      const res = await decide(id, { decision: 'accept', verification: 'verified_by_phone' });
      assert.equal(res.status, 200);
      // II.12.7 itself and its b slot are active; the a slot was hidden earlier.
      assert.equal(res.body.hidden, 2);
    });

    it('a closed request cannot be decided again', async () => {
      const [closed] = await q(
        "SELECT id FROM hide_requests WHERE tenant_id = $1 AND status = 'declined' LIMIT 1",
        [tenant.id],
      );
      const res = await decide(closed.id, { decision: 'decline' });
      assert.equal(res.status, 409);
    });

    it('accept refuses an unverified owner', async () => {
      const id = await openRequest('II.12.9');
      const res = await decide(id, { decision: 'accept', verification: 'not_verified' });
      assert.equal(res.status, 400);
      const [still] = await q('SELECT status FROM hide_requests WHERE id = $1', [id]);
      assert.equal(still.status, 'open');
    });

    it('closes an error report once, and not again', async () => {
      const [report] = await q('SELECT id FROM error_reports WHERE tenant_id = $1 LIMIT 1', [
        tenant.id,
      ]);
      const first = await call(
        'PATCH',
        `/api/admin/t/${tenantSlug}/g/north/error-reports/${report.id}`,
        {
          cookie: cookies.inbox,
          origin: app.base,
          json: { status: 'closed', note: 'korjattu' },
        },
      );
      assert.equal(first.status, 200);
      assert.equal(first.body.report.status, 'closed');
      const again = await call(
        'PATCH',
        `/api/admin/t/${tenantSlug}/g/north/error-reports/${report.id}`,
        {
          cookie: cookies.inbox,
          origin: app.base,
          json: { status: 'closed' },
        },
      );
      assert.equal(again.status, 409);
    });
  });

  describe('audit trail', () => {
    it('request actions are audited without contact data, reason, message or note', async () => {
      const rows = await q(
        "SELECT action, target, before, after FROM audit_events WHERE tenant_id = $1 AND action LIKE 'request.%'",
        [tenant.id],
      );
      assert.ok(rows.length >= 5, 'one row per decision');
      const text = JSON.stringify(rows);
      for (const secret of [EMAIL, PHONE, REASON, 'soitettu', 'korjattu', 'Rivi puuttuu']) {
        assert.equal(text.includes(secret), false, `audit does not contain ${secret}`);
      }
      const accept = rows.find(
        (r) => r.action === 'request.hide_accept' && r.after.code === 'II.12.8',
      );
      assert.ok(accept, 'the accept of II.12.8 is audited');
      assert.equal(accept.after.decision, 'accept');
      assert.equal(accept.after.verification, 'verified_by_phone');
    });
  });

  describe('public search after acceptance', () => {
    it('finds only the graves that are still active', async () => {
      await owner.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, name)
         VALUES ($1, $2, 'II.12.9', 'II', 12, 9, 'Kohde Pysyy')`,
        [tenant.id, northId],
      );
      const res = await call('GET', `${pub}/graves/search?name=Kohde`);
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.body.results.map((r) => r.name),
        ['Kohde Pysyy'],
      );
    });
  });

  describe('contact data never leaves through public routes', () => {
    it('public responses carry no contact fields', async () => {
      const res = await call('GET', `${pub}/graves/search?name=Kohde`);
      const text = JSON.stringify(res.body);
      assert.equal(text.includes(EMAIL), false);
      assert.equal(text.includes('contact'), false);
    });
  });
});

describe('request rate limit', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const slug = `rlim-${suffix()}`;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    await makeTenant(app.pool, slug, ['north']);
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  it('allows 10 submissions an hour per client, then answers 429', async () => {
    const body = { grave_code: 'II.1.1', reason: REASON, contact_email: EMAIL };
    const statuses = [];
    for (let i = 0; i < 11; i += 1) {
      const res = await fetch(`${app.base}/api/public/${slug}/north/hide-requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      statuses.push(res.status);
      if (res.status === 429) assert.ok(Number(res.headers.get('retry-after')) > 0);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(202));
    assert.equal(statuses[10], 429);
  });
});

describe('staff notice by mail relay', () => {
  it('posts to the relay once per stored request, and never fails the answer', async () => {
    const { createServer } = await import('node:http');
    /** @type {string[]} */
    const received = [];
    let respondWith = 202;
    const stub = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
      });
      req.on('end', () => {
        received.push(`${req.headers.authorization}|${data}`);
        res.statusCode = respondWith;
        res.end();
      });
    });
    await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const port = stub.address().port;

    const slug = `mail-${suffix()}`;
    const owner = ownerPool();
    await prepareDatabase(owner);
    const app = await startApp({
      env: {
        MAIL_RELAY_URL: `http://127.0.0.1:${port}/send`,
        MAIL_RELAY_TOKEN: 'relay-token-0123456789',
        MAIL_FROM: 'sigma@example.org',
        STAFF_NOTIFY_EMAIL: 'staff@example.org',
      },
    });
    try {
      await makeTenant(app.pool, slug, ['north']);
      const body = {
        grave_code: 'II.1.1',
        reason: 'salainen syy 4711',
        contact_email: 'owner-mail@example.org',
      };
      const res = await fetch(`${app.base}/api/public/${slug}/north/hide-requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 202);

      for (let i = 0; i < 50 && received.length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      assert.equal(received.length, 1);
      assert.match(received[0], /^Bearer relay-token-0123456789\|/);
      assert.equal(received[0].includes('salainen syy 4711'), false);
      assert.equal(received[0].includes('owner-mail@example.org'), false);
      assert.equal(received[0].includes('II.1.1'), false);

      respondWith = 500;
      const failing = await fetch(`${app.base}/api/public/${slug}/north/error-reports`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Virhe' }),
      });
      assert.equal(failing.status, 202, 'a relay failure does not reach the requester');
    } finally {
      await app.close();
      await owner.end();
      await new Promise((resolve) => stub.close(resolve));
    }
  });

  it('sends nothing when the relay is not configured', async () => {
    const slug = `nomail-${suffix()}`;
    const owner = ownerPool();
    await prepareDatabase(owner);
    const app = await startApp();
    try {
      await makeTenant(app.pool, slug, ['north']);
      const res = await fetch(`${app.base}/api/public/${slug}/north/error-reports`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Ilman postia' }),
      });
      assert.equal(res.status, 202);
    } finally {
      await app.close();
      await owner.end();
    }
  });
});
