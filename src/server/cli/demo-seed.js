import { parseArgs } from 'node:util';
import { loadConfig, ConfigError } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { withTenant } from '../db/withTenant.js';
import { createGraveyard, createTenant } from '../services/tenancy.js';
import { saveWorkingText, publishWorking } from '../maps/service.js';
import { addDeniedCode } from '../graves/service.js';
import { parseDenyEntry } from '../graves/denied.js';
import { createErrorReport, createHideRequest } from '../requests/service.js';
import { describeError } from './shared.js';

/**
 * Demo seed for Sigma (P14). Creates a demo tenant "example" ("Example Parish")
 * with one graveyard, a small invented map, mock graves with invented names,
 * a deny list, a hide request and an error report.
 *
 * Every name, date and e-mail address here is invented. Nothing is copied from a
 * register. The script empties the database first, so it refuses to run unless
 * --fresh is given, and it refuses in production.
 *
 * Usage: npm run demo:seed -- --fresh
 */

const TENANT = { slug: 'example', name: 'Example Parish' };
const GRAVEYARD = { slug: 'main', name: 'Example graveyard', sort: 0 };
const DEMO_SUB = 'dev:demo-seed';

/** Invented first and last names. None of them belongs to a real person. */
const FIRST = [
  'Aino',
  'Eero',
  'Helmi',
  'Ilmari',
  'Kaarina',
  'Lauri',
  'Mari',
  'Onni',
  'Sanna',
  'Veikko',
];
const LAST = ['Mallinen', 'Esimerkki', 'Testinen', 'Kuvitteellinen', 'Malliputi', 'Fiktiivi'];

/**
 * Builds the invented map. Section I has lines 1 and 2 (sides a and b), section II
 * has line 12 with side a and b. Graves are staff-only points on their own layer.
 *
 * @returns {{ svg: string, codes: string[] }}
 */
export function demoMapSvg() {
  const codes = [];
  const graves = [];
  const addGraves = (section, line, places, yBase) => {
    for (let place = 1; place <= places; place += 1) {
      for (const slot of ['a', 'b']) {
        const code = `${section}.${line}.${place}.${slot}`;
        codes.push(code);
        const cx = 20 + place * 14;
        const cy = yBase + (slot === 'a' ? 6 : 16);
        graves.push(
          `    <circle id="g-${section}-${line}-${place}-${slot}" data-kind="grave" data-section="${section}" data-line="${line}" data-grave="${place}" data-slot="${slot}" cx="${cx}" cy="${cy}" r="1"/>`,
        );
      }
    }
  };
  addGraves('I', 1, 8, 20);
  addGraves('II', 12, 7, 20);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240" data-sigma-schema="1">
  <title>Example graveyard (invented demo map)</title>
  <g data-layer="sections" data-name="Sections" data-visible-default="true" data-sort="0">
    <polygon id="s-I" data-kind="section" data-section="I" points="0,0 190,0 190,120 0,120"/>
    <polygon id="s-II" data-kind="section" data-section="II" points="210,0 400,0 400,240 210,240"/>
  </g>
  <g data-layer="lines" data-name="Lines" data-visible-default="true" data-sort="1">
    <polygon id="l-I-1-a" data-kind="line" data-section="I" data-line="1" data-side="a" data-start="0" data-end="2" data-grave-count="8" data-midline="0,60 190,60" points="0,0 190,0 190,60 0,60"/>
    <polygon id="l-I-1-b" data-kind="line" data-section="I" data-line="1" data-side="b" data-start="0" data-end="2" data-grave-count="8" data-midline="0,60 190,60" points="0,60 190,60 190,120 0,120"/>
    <polygon id="l-II-12-single" data-kind="line" data-section="II" data-line="12" data-side="single" data-start="0" data-end="2" data-grave-count="7" data-midline="210,120 400,120" points="210,0 400,0 400,240 210,240"/>
  </g>
  <g data-layer="graves" data-name="Graves" data-visible-default="false" data-sort="2">
${graves.join('\n')}
  </g>
  <g data-layer="buildings" data-name="Buildings" data-visible-default="true" data-sort="3">
    <polygon id="f-chapel" data-kind="building" data-name="Chapel" points="200,180 240,180 240,220 200,220"/>
  </g>
</svg>
`;
  return { svg, codes };
}

/**
 * Grave rows for the demo. Every grave gets an invented name and dates. Codes
 * come from the map, so every grave can be located.
 *
 * @param {string[]} codes
 * @returns {{ code: string, section: string, line: number, place: number, slot: string | null, name: string, birth: string, death: string }[]}
 */
export function demoGraves(codes) {
  return codes.map((code, index) => {
    const [section, line, place, slot] = code.split('.');
    const first = FIRST[index % FIRST.length];
    const last = LAST[(index * 7) % LAST.length];
    const birthYear = 1930 + ((index * 3) % 60);
    const deathYear = birthYear + 60 + (index % 25);
    return {
      code,
      section,
      line: Number(line),
      place: Number(place),
      slot,
      name: `${last} ${first}`,
      birth: `${birthYear}-03-${String((index % 27) + 1).padStart(2, '0')}`,
      death: `${deathYear}-11-${String((index % 27) + 1).padStart(2, '0')}`,
    };
  });
}

/** @returns {Promise<number>} process exit code */
async function main() {
  const { values } = parseArgs({ options: { fresh: { type: 'boolean' } }, strict: true });
  if (!values.fresh) {
    console.error(
      'This script empties the database. Run it with --fresh on a demo database: npm run demo:seed -- --fresh',
    );
    return 2;
  }

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : describeError(err));
    return 1;
  }
  if (config.nodeEnv === 'production') {
    console.error('demo:seed refuses to run when NODE_ENV=production');
    return 1;
  }

  const pool = createPool(config);
  try {
    await runMigrations(pool);
    const { rows } = await pool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
    );
    if (rows.length > 0) {
      const names = rows.map((row) => `"${row.tablename}"`).join(', ');
      await pool.query(`TRUNCATE ${names} RESTART IDENTITY CASCADE`);
    }

    const tenant = await createTenant(pool, TENANT);
    const graveyard = await createGraveyard(pool, { tenantSlug: TENANT.slug, ...GRAVEYARD });
    const { svg, codes } = demoMapSvg();
    const graves = demoGraves(codes);

    await withTenant(pool, tenant.id, async (client) => {
      await saveWorkingText(client, {
        tenantId: tenant.id,
        graveyardId: graveyard.id,
        userSub: DEMO_SUB,
        svgText: svg,
      });
      await publishWorking(client, {
        tenantId: tenant.id,
        graveyardId: graveyard.id,
        userSub: DEMO_SUB,
        note: 'Demo map',
      });
      for (const grave of graves) {
        await client.query(
          `INSERT INTO graves (tenant_id, graveyard_id, grave_code, section, line, place, slot, name,
                               status, birth_date, death_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9, $10)`,
          [
            tenant.id,
            graveyard.id,
            grave.code,
            grave.section,
            grave.line,
            grave.place,
            grave.slot,
            grave.name,
            grave.birth,
            grave.death,
          ],
        );
      }
      // Deny list: one place and one wildcard, both written with the same parser staff use.
      for (const entry of ['I.1.8', 'II.12.6.*']) {
        const parsed = parseDenyEntry(entry);
        if (!parsed.ok) throw new Error(`bad demo deny entry ${entry}`);
        await addDeniedCode(client, {
          tenantId: tenant.id,
          graveyardId: graveyard.id,
          code: parsed.value,
          reason: 'Demo: not to be shown',
          userSub: DEMO_SUB,
        });
      }
      await createHideRequest(client, {
        tenantId: tenant.id,
        graveyardId: graveyard.id,
        input: {
          grave_code: 'I.1.3.a',
          reason: 'Demo request from a relative',
          contact_email: 'relative@example.invalid',
        },
      });
      await createErrorReport(client, {
        tenantId: tenant.id,
        graveyardId: graveyard.id,
        input: {
          message: 'Demo: the name of a grave is spelled wrong',
          contact_email: 'visitor@example.invalid',
        },
      });
    });

    console.log(
      `Demo seeded: tenant ${TENANT.slug}, graveyard ${GRAVEYARD.slug}, ${graves.length} graves, 2 deny entries, 1 hide request, 1 error report.`,
    );
    return 0;
  } catch (err) {
    console.error(describeError(err));
    return 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
