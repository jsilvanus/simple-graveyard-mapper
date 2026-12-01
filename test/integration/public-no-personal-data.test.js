import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { withTenant } from '../../src/server/db/withTenant.js';
import { publishWorking, saveWorkingText } from '../../src/server/maps/service.js';
import { ownerPool, prepareDatabase } from './helpers.js';
import { makeTenant, startApp, suffix } from './auth-harness.js';

const validMap = readFileSync(new URL('../fixtures/svg/valid-map.svg', import.meta.url), 'utf8');

/** Names that must never show up in any public response. */
const NAMES = ['Zzyzx Qwertynen', 'Hidden Quuxila', 'Denied Fooberg'];

/** Strings that mark grave records or contact data. */
const FORBIDDEN = [
  /\sdata-grave="/,
  /\sdata-slot="/,
  /data-kind="grave"/,
  /data-layer="graves"/,
  /contact_email/,
  /contact_phone/,
  /hide_request/,
];

describe('public responses carry no grave or contact data', () => {
  /** @type {Awaited<ReturnType<typeof startApp>>} */
  let app;
  /** @type {import('pg').Pool} */
  let owner;
  const slug = `nopd-${suffix()}`;
  /** @type {{ id: string }} */
  let tenant;
  /** @type {string} */
  let northId;

  before(async () => {
    owner = ownerPool();
    await prepareDatabase(owner);
    app = await startApp({ env: { CORS_ORIGINS: 'https://embed.example.test' } });
    const made = await makeTenant(app.pool, slug, ['north']);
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

    const rows = [
      [NAMES[0], 'II.1.1', 'active'],
      [NAMES[1], 'II.1.2', 'hidden'],
      [NAMES[2], 'II.1.3', 'active'],
    ];
    for (const [name, code, status] of rows) {
      const [section, line, place] = code.split('.');
      await owner.query(
        `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, name, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tenant.id, northId, code, section, Number(line), Number(place), name, status],
      );
    }
    await owner.query(
      `INSERT INTO denied_codes (tenant_id, graveyard_id, grave_code, created_by)
       VALUES ($1, $2, 'II.1.3', 'tester')`,
      [tenant.id, northId],
    );
  });

  after(async () => {
    await app?.close();
    await owner?.end();
  });

  const paths = [
    '/api/public/__SLUG__',
    '/api/public/__SLUG__/north/meta',
    '/api/public/__SLUG__/north/map',
    '/api/public/__SLUG__/north/map?background=1',
    '/api/public/__SLUG__/north/map?layers=sections,lines,buildings',
    '/api/public/__SLUG__/north/map?layers=graves',
    '/api/public/__SLUG__/north/graves',
    '/api/public/__SLUG__/north/search?q=Zzyzx',
    '/m/__SLUG__/north',
    '/m/__SLUG__/north?section=II&line=1',
  ];

  for (const template of paths) {
    it(`${template.replace('__SLUG__', ':tenant')} contains no grave data, names or contact fields`, async () => {
      const res = await fetch(`${app.base}${template.replace('__SLUG__', slug)}`, {
        headers: { Origin: 'https://embed.example.test' },
        redirect: 'manual',
      });
      const text = await res.text();
      const everything = `${[...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n')}\n${text}`;
      for (const pattern of FORBIDDEN) {
        assert.ok(!pattern.test(everything), `${pattern} must not appear (status ${res.status})`);
      }
      for (const name of NAMES) {
        assert.ok(!everything.includes(name), `${name} must not appear (status ${res.status})`);
      }
    });
  }

  it('the published map really did contain a graves layer before publicView removed it', async () => {
    assert.match(validMap, /data-layer="graves"/);
  });
});
