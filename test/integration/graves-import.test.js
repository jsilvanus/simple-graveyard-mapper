import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { ownerPool, prepareDatabase } from './helpers.js';
import { cookieFor, makeTenant, startApp, suffix } from './auth-harness.js';

const SAMPLE = readFileSync(
  new URL('../fixtures/import/hauta-prime-sample.csv', import.meta.url),
  'utf8',
);

/** CSV with the given data rows (header included). */
const csv = (rows) => ['Nimi;Hauta;Vanha hauta;Poisto', ...rows].join('\n');

describe('grave import, grave records and deny list (P8)', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const s = suffix();
  const tenantSlug = `grv-${s}`;
  const otherSlug = `grv-other-${s}`;
  /** @type {Record<string, string>} */
  const cookies = {};
  let tenantId;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp();
    const tenant = await makeTenant(app.pool, tenantSlug, ['north']);
    tenantId = tenant.tenant.id;
    await makeTenant(app.pool, otherSlug, ['north']);
    const users = {
      admin: {
        sub: `admin-${s}`,
        groupRights: { [tenantSlug]: ['view', 'import', 'graves', 'admin'] },
      },
      viewer: { sub: `viewer-${s}`, groupRights: { [tenantSlug]: ['view'] } },
      other: {
        sub: `other-${s}`,
        groupRights: { [otherSlug]: ['view', 'import', 'graves', 'admin'] },
      },
    };
    for (const [key, user] of Object.entries(users)) {
      cookies[key] = await cookieFor(app.config, app.pool, user);
    }
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const base = () => `/api/admin/t/${tenantSlug}/g/north`;

  function call(method, path, cookie, { json, form, headers = {}, origin = app.base } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (origin) h.origin = origin;
    let body;
    if (form) body = form;
    else if (json !== undefined) {
      h['content-type'] = 'application/json';
      body = JSON.stringify(json);
    }
    return fetch(`${app.base}${path}`, { method, headers: h, body, redirect: 'manual' });
  }

  function upload(cookie, { text, adapter = 'hauta-prime', type = 'additive', removed }) {
    const form = new FormData();
    form.append('file', new Blob([text], { type: 'text/csv' }), 'import.csv');
    form.append('adapter', adapter);
    form.append('type', type);
    const headers = removed === undefined ? {} : { 'X-Sigma-Removed-Client': String(removed) };
    return call('POST', `${base()}/imports`, cookie, { form, headers });
  }

  async function allGraves(cookie = cookies.viewer) {
    const res = await call('GET', `${base()}/graves?section=`, cookie);
    assert.equal(res.status, 200);
    return (await res.json()).graves;
  }

  describe('dry run and commit', () => {
    let runId;

    it('a dry run reports every outcome with exact counts and writes no graves', async () => {
      const res = await upload(cookies.admin, { text: SAMPLE, removed: 3 });
      assert.equal(res.status, 201);
      const body = await res.json();
      runId = body.run.id;
      assert.equal(body.run.status, 'dry_run');
      assert.deepEqual(
        {
          received: body.run.counts.received,
          removed_client: body.run.counts.removed_client,
          removed_server: body.run.counts.removed_server,
          invalid: body.run.counts.invalid,
          duplicates: body.run.counts.duplicates,
          denied: body.run.counts.denied,
          existing: body.run.counts.existing,
          to_insert: body.run.counts.to_insert,
        },
        {
          received: 12,
          removed_client: 3,
          removed_server: 2,
          invalid: 1,
          duplicates: 1,
          denied: 0,
          existing: 0,
          to_insert: 8,
        },
      );
      assert.equal(body.examples.to_insert.length, 8);
      assert.equal(body.examples.invalid[0].error, 'slot');
      assert.equal(body.examples.invalid[0].grave_code_raw, 'II.13.2.c');
      assert.deepEqual(await allGraves(), []);
    });

    it('a removed row never appears in the stored examples', async () => {
      const res = await call('GET', `${base()}/imports/${runId}`, cookies.admin);
      const body = await res.json();
      const names = JSON.stringify(body.examples);
      assert.doesNotMatch(names, /Lahtinen|Mäkinen/);
    });

    it('commit inserts the new graves; a second commit is refused with 409', async () => {
      const res = await call('POST', `${base()}/imports/${runId}/commit`, cookies.admin);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.committed.inserted, 8);
      const again = await call('POST', `${base()}/imports/${runId}/commit`, cookies.admin);
      assert.equal(again.status, 409);
      assert.equal((await allGraves()).length, 8);
    });

    it('a graveyard with a grave code and a name keeps one row per person', async () => {
      const graves = await allGraves();
      const slots = graves.filter(
        (g) => g.grave_code === 'II.12.7.a' || g.grave_code === 'II.12.7.b',
      );
      assert.equal(slots.length, 2);
      assert.equal(graves.find((g) => g.grave_code === 'II.13.2.a').section, 'II');
    });

    it('a viewer cannot start an import (403)', async () => {
      const res = await upload(cookies.viewer, { text: SAMPLE });
      assert.equal(res.status, 403);
    });

    it('a user with no rights on this tenant is refused (403)', async () => {
      const res = await upload(cookies.other, { text: SAMPLE });
      assert.equal(res.status, 403);
    });
  });

  describe('additive and replacing', () => {
    it('a denied code added between dry run and commit is still excluded', async () => {
      const text = csv(['Toinen Kaisa;VIII.1.2;;', 'Uusi Ihminen;V.1.1;;']);
      const run = await (await upload(cookies.admin, { text })).json();
      const denied = await call('POST', `${base()}/denied-codes`, cookies.admin, {
        json: { grave_code: 'VIII.1.2', reason: 'test' },
      });
      assert.equal(denied.status, 201);
      const committed = await call('POST', `${base()}/imports/${run.run.id}/commit`, cookies.admin);
      const body = await committed.json();
      assert.equal(body.committed.inserted, 1);
      assert.equal(body.committed.denied_at_commit, 1);
      const codes = (await allGraves()).map((g) => g.grave_code);
      assert.ok(!codes.includes('VIII.1.2'));
      assert.ok(codes.includes('V.1.1'));
    });

    it('deny list hides an existing grave with that code', async () => {
      const graves = await allGraves();
      const hakala = graves.find((g) => g.name === 'Hakala Jussi');
      assert.equal(hakala.status, 'active');
      const res = await call('POST', `${base()}/denied-codes`, cookies.admin, {
        json: { grave_code: 'IV.1.3' },
      });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).hidden, 1);
      const after = (await allGraves()).find((g) => g.name === 'Hakala Jussi');
      assert.equal(after.status, 'hidden');
    });

    it('a hidden grave cannot be made active again while its code is denied', async () => {
      const grave = (await allGraves()).find((g) => g.name === 'Hakala Jussi');
      const res = await call('PATCH', `${base()}/graves/${grave.id}`, cookies.admin, {
        json: { status: 'active' },
      });
      assert.equal(res.status, 409);
    });

    it('a denied code without a slot also covers its a and b slots; a slotted code only its slot', async () => {
      const seed = csv([
        'Slot Aaro;IX.5.7.a;;',
        'Slot Bertta;IX.5.7.b;;',
        'Slot Celia;IX.5.8.a;;',
        'Slot Dagmar;IX.5.8.b;;',
        'Slot Eino;IX.5.9;;',
      ]);
      const dry = await (await upload(cookies.admin, { text: seed })).json();
      assert.equal(dry.run.counts.to_insert, 5);
      await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      const statusOf = async (name) => (await allGraves()).find((g) => g.name === name).status;

      // A slotted denial hides only that slot.
      const slotted = await call('POST', `${base()}/denied-codes`, cookies.admin, {
        json: { grave_code: 'IX.5.8.a' },
      });
      assert.equal((await slotted.json()).hidden, 1);
      assert.equal(await statusOf('Slot Celia'), 'hidden');
      assert.equal(await statusOf('Slot Dagmar'), 'active');

      // A denial without a slot hides the code and both of its slots.
      const plain = await call('POST', `${base()}/denied-codes`, cookies.admin, {
        json: { grave_code: 'IX.5.7' },
      });
      assert.equal((await plain.json()).hidden, 2);
      assert.equal(await statusOf('Slot Aaro'), 'hidden');
      assert.equal(await statusOf('Slot Bertta'), 'hidden');
      assert.equal(await statusOf('Slot Eino'), 'active');

      // The importer blocks the slots of IX.5.7 and the slot IX.5.8.a only.
      const again = csv([
        'Uusi Slot A;IX.5.7.a;;',
        'Uusi Slot B;IX.5.7.b;;',
        'Uusi Plain;IX.5.7;;',
        'Uusi Celia;IX.5.8.a;;',
        'Uusi Dagmar;IX.5.8.c;;',
        'Uusi Free;IX.5.8.b;;',
      ]);
      const second = await (await upload(cookies.admin, { text: again })).json();
      assert.equal(second.run.counts.denied, 4);
      assert.equal(second.run.counts.invalid, 1);
      assert.equal(second.run.counts.to_insert, 1, 'only IX.5.8.b is free');
      await call('POST', `${base()}/imports/${second.run.id}/discard`, cookies.admin);

      // A grave under a denied code cannot be made active again.
      const aaro = (await allGraves()).find((g) => g.name === 'Slot Aaro');
      const unhide = await call('PATCH', `${base()}/graves/${aaro.id}`, cookies.admin, {
        json: { status: 'active' },
      });
      assert.equal(unhide.status, 409);
    });

    it('replacing never deletes on its own: missing graves block the commit until decided', async () => {
      const laine = (await allGraves()).find((g) => g.name === 'Laine Olli');
      await call('PATCH', `${base()}/graves/${laine.id}`, cookies.admin, {
        json: { status: 'hidden' },
      });
      // Line 12 holds Kuusisto, Virtanen and Korhonen (all active); the file has Kuusisto only.
      const text = csv(['Kuusisto Liisa;II.12.7a;;']);
      const dry = await (await upload(cookies.admin, { text, type: 'replacing' })).json();
      assert.equal(dry.run.counts.missing, 2);
      assert.equal(dry.run.counts.to_insert, 0);
      const blocked = await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      assert.equal(blocked.status, 409);
      assert.equal((await blocked.json()).details.code, 'missing_undecided');
      assert.equal((await allGraves()).filter((g) => g.line === 12).length, 3, 'nothing deleted');

      const list = await (
        await call('GET', `${base()}/imports/${dry.run.id}/missing`, cookies.admin)
      ).json();
      assert.equal(list.items.length, 2);
      const virtanen = list.items.find((i) => i.name.startsWith('Virtanen'));
      const korhonen = list.items.find((i) => i.name.startsWith('Korhonen'));
      const one = await call(
        'POST',
        `${base()}/imports/${dry.run.id}/missing/decisions`,
        cookies.admin,
        {
          json: { decisions: [{ grave_id: virtanen.grave_id, decision: 'remove' }] },
        },
      );
      assert.equal((await one.json()).updated, 1);
      await call('POST', `${base()}/imports/${dry.run.id}/missing/decisions`, cookies.admin, {
        json: { decisions: [{ grave_id: korhonen.grave_id, decision: 'hide' }] },
      });
      const res = await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.committed.removed, 1);
      assert.equal(body.committed.hidden, 1);
      const line12 = (await allGraves()).filter((g) => g.line === 12);
      assert.equal(line12.length, 2, 'Virtanen removed; Korhonen hidden and kept');
      assert.equal(line12.find((g) => g.name.startsWith('Korhonen')).status, 'hidden');
    });

    it('a graves change after the dry run is refused with 409 and needs a new dry run', async () => {
      const dry = await (
        await upload(cookies.admin, { text: csv(['Muutos Mikko;VI.2.2;;']), type: 'full' })
      ).json();
      await call('POST', `${base()}/imports/${dry.run.id}/missing/decisions`, cookies.admin, {
        json: { all: true, decision: 'keep' },
      });
      // A new grave appears in the graveyard after the dry run.
      const other = await (
        await upload(cookies.admin, { text: csv(['Uusi Ville;VI.2.3;;']) })
      ).json();
      await call('POST', `${base()}/imports/${other.run.id}/commit`, cookies.admin);
      const res = await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      assert.equal(res.status, 409);
      assert.equal((await res.json()).details.code, 'graves_changed');
      await call('POST', `${base()}/imports/${dry.run.id}/discard`, cookies.admin);
    });

    it('a hidden grave survives a replacing import of its line', async () => {
      const text = csv(['Laine Olli;II.14.9;;']);
      const dry = await (await upload(cookies.admin, { text, type: 'replacing' })).json();
      assert.equal(dry.run.counts.existing, 1);
      assert.equal(dry.run.counts.to_insert, 0);
      await call('POST', `${base()}/imports/${dry.run.id}/missing/decisions`, cookies.admin, {
        json: { all: true, decision: 'keep' },
      });
      await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      const laine = (await allGraves()).find((g) => g.name === 'Laine Olli');
      assert.equal(laine.status, 'hidden');
    });

    it('discard leaves no graves and refuses a later commit', async () => {
      const dry = await (
        await upload(cookies.admin, { text: csv(['Discard Me;VI.1.1;;']) })
      ).json();
      const res = await call('POST', `${base()}/imports/${dry.run.id}/discard`, cookies.admin);
      assert.equal(res.status, 200);
      const commit = await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      assert.equal(commit.status, 409);
      assert.ok(!(await allGraves()).some((g) => g.name === 'Discard Me'));
    });
  });

  describe('missing graves (P12d)', () => {
    it('full import lists missing graves in pages, decides per row and in bulk, and commits exactly', async () => {
      // Seed a line with four graves via an additive import.
      const seed = csv([
        'Pitkä Pekka;X.5.1;;',
        'Pitkä Paula;X.5.2;;',
        'Pitkä Pirjo;X.5.3;;',
        'Pitkä Pauli;X.5.4;;',
      ]);
      await call(
        'POST',
        `${base()}/imports/${(await (await upload(cookies.admin, { text: seed })).json()).run.id}/commit`,
        cookies.admin,
      );
      const dry = await (
        await upload(cookies.admin, { text: csv(['Pitkä Pekka;X.5.1;;']), type: 'full' })
      ).json();
      assert.ok(dry.run.counts.missing >= 3);
      const missing = dry.run.counts.missing;
      const list = await (
        await call('GET', `${base()}/imports/${dry.run.id}/missing?filter=undecided`, cookies.admin)
      ).json();
      assert.ok(list.items.length <= 50);
      assert.ok(list.items.every((i) => i.decision === null));
      const ids = list.items.map((i) => i.grave_id);
      const decided = await call(
        'POST',
        `${base()}/imports/${dry.run.id}/missing/decisions`,
        cookies.admin,
        {
          json: { decisions: ids.slice(0, 1).map((grave_id) => ({ grave_id, decision: 'keep' })) },
        },
      );
      assert.equal((await decided.json()).updated, 1);
      const blocked = await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      assert.equal((await blocked.json()).details.undecided, missing - 1);
      await call('POST', `${base()}/imports/${dry.run.id}/missing/decisions`, cookies.admin, {
        json: { all: true, decision: 'hide', filter: 'undecided' },
      });
      const res = await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.committed.kept, 1);
      assert.equal(body.committed.hidden, missing - 1);
      assert.equal(body.committed.removed, 0);
      const graves = await allGraves();
      assert.equal(graves.find((g) => g.grave_code === 'X.5.1').status, 'active');
    });

    it('a decision for a grave outside the run is ignored; another tenant cannot reach the run', async () => {
      const dry = await (
        await upload(cookies.admin, { text: csv(['Vain Vilho;X.6.1;;']), type: 'full' })
      ).json();
      const stray = await call(
        'POST',
        `${base()}/imports/${dry.run.id}/missing/decisions`,
        cookies.admin,
        {
          json: {
            decisions: [{ grave_id: '00000000-0000-4000-8000-000000000000', decision: 'remove' }],
          },
        },
      );
      assert.equal((await stray.json()).updated, 0);
      const foreign = await call(
        'GET',
        `/api/admin/t/${otherSlug}/g/north/imports/${dry.run.id}/missing`,
        cookies.other,
      );
      assert.equal(foreign.status, 404);
      await call('POST', `${base()}/imports/${dry.run.id}/discard`, cookies.admin);
    });

    it('a bad cursor is refused', async () => {
      const dry = await (
        await upload(cookies.admin, { text: csv(['Vain Vilho;X.6.2;;']), type: 'full' })
      ).json();
      const res = await call(
        'GET',
        `${base()}/imports/${dry.run.id}/missing?cursor=%%%`,
        cookies.admin,
      );
      assert.equal(res.status, 400);
      await call('POST', `${base()}/imports/${dry.run.id}/discard`, cookies.admin);
    });
  });

  describe('listing and personal data', () => {
    it('lists in pages of 50 with a cursor', async () => {
      const rows = Array.from({ length: 55 }, (_, i) => `Henkilö ${i};VII.7.${i + 1};;`);
      const dry = await (await upload(cookies.admin, { text: csv(rows) })).json();
      await call('POST', `${base()}/imports/${dry.run.id}/commit`, cookies.admin);

      const first = await (
        await call('GET', `${base()}/graves?section=VII`, cookies.viewer)
      ).json();
      assert.equal(first.graves.length, 50);
      assert.ok(first.next_cursor);
      const second = await (
        await call(
          'GET',
          `${base()}/graves?section=VII&cursor=${first.next_cursor}`,
          cookies.viewer,
        )
      ).json();
      assert.equal(second.graves.length, 5);
      assert.equal(second.next_cursor, null);
      const ids = new Set([...first.graves, ...second.graves].map((g) => g.id));
      assert.equal(ids.size, 55);
    });

    it('a bad cursor is refused', async () => {
      const res = await call('GET', `${base()}/graves?cursor=not-a-cursor`, cookies.viewer);
      assert.equal(res.status, 400);
    });

    it('the audit trail holds counts and no names or codes after a full import', async () => {
      const { rows } = await owner.query(
        `SELECT action, target, before::text AS b, after::text AS a FROM audit_events
          WHERE tenant_id = $1 AND action LIKE 'import.%'`,
        [tenantId],
      );
      assert.ok(rows.length >= 4);
      const text = JSON.stringify(rows);
      for (const word of ['Kuusisto', 'Virtanen', 'Henkilö', 'Rantanen', 'Uusi']) {
        assert.ok(!text.includes(word), word);
      }
      assert.ok(!/[IVX]+\.\d+\.\d+/.test(text.replace(/"target":"[^"]*"/g, '')));
    });

    it('a deny-list code must be a canonical grave code', async () => {
      const res = await call('POST', `${base()}/denied-codes`, cookies.admin, {
        json: { grave_code: 'nope' },
      });
      assert.equal(res.status, 400);
    });
  });
});
