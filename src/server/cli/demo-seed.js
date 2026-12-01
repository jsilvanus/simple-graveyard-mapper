import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createStorage } from '../storage/index.js';
import { storeAsset } from '../maps/assets.js';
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
const GRAVEYARD = { slug: 'main', name: 'Demo graveyard (map of a Finnish churchyard)', sort: 0 };
const DEMO_SUB = 'dev:demo-seed';
const DEMO_GRAVES_PER_LINE = 4;
const MAP_FILE = fileURLToPath(
  new URL('../../../demo/riihimaen-hautausmaa/map.svg', import.meta.url),
);
const BACKGROUND_FILE = fileURLToPath(
  new URL('../../../demo/riihimaen-hautausmaa/hautausmaa-kartta-v1-image.jpg', import.meta.url),
);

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
 * Builds the demo map: the Riihimäen hautausmaa sections (from
 * demo/riihimaen-hautausmaa/map.svg, made by scripts/build-riihimaen-demo-map.mjs)
 * plus invented mock lines and graves. The mock lines are not the real rows of the
 * graveyard. They are placeholders that let the demo show search and filters until
 * staff trace the real lines in the editor.
 *
 * @param {string | null} [backgroundAssetId] uploaded background image, if any
 * @returns {{ svg: string, codes: string[] }}
 */
export function demoMapSvg(backgroundAssetId = null) {
  const base = readFileSync(MAP_FILE, 'utf8');
  const sections = [
    ...base.matchAll(/<path id="[^"]*" data-kind="section" data-section="([^"]+)" d="([^"]+)"\/>/g),
  ];
  const codes = [];
  const lineRows = [];
  const graveRows = [];
  for (const [, label, d] of sections) {
    const box = bounds(d);
    if (!box) continue;
    const { minX, minY, maxX, maxY } = box;
    const w = maxX - minX;
    const h = maxY - minY;
    const x1 = minX + w * 0.15;
    const x2 = maxX - w * 0.15;
    const y1 = minY + h * 0.4;
    const y2 = minY + h * 0.6;
    const count = DEMO_GRAVES_PER_LINE;
    lineRows.push(
      `    <polygon id="l-${label}-1-single" data-kind="line" data-section="${label}" data-line="1" data-side="single" data-start="0" data-end="2" data-grave-count="${count}" points="${x1.toFixed(2)},${y1.toFixed(2)} ${x2.toFixed(2)},${y1.toFixed(2)} ${x2.toFixed(2)},${y2.toFixed(2)} ${x1.toFixed(2)},${y2.toFixed(2)}"/>`,
    );
    for (let place = 1; place <= count; place += 1) {
      const code = `${label}.1.${place}`;
      codes.push(code);
      const cx = x1 + ((x2 - x1) * (place - 0.5)) / count;
      graveRows.push(
        `    <circle id="g-${label}-1-${place}" data-kind="grave" data-section="${label}" data-line="1" data-grave="${place}" cx="${cx.toFixed(2)}" cy="${((y1 + y2) / 2).toFixed(2)}" r="${(w / 120).toFixed(2)}"/>`,
      );
    }
  }
  const background = backgroundAssetId
    ? `  <g data-layer="background" data-asset="${backgroundAssetId}" data-dx="0" data-dy="0" data-scale="1" data-opacity="0.6" data-visible-default="true"/>\n`
    : '';
  const svg = base
    .replace(/\n<\/svg>\s*$/, '')
    .replace(/(<svg[^>]*>\n)/, `$1${background}`)
    .concat(
      `\n  <g data-layer="lines" data-name="Mock lines (invented)" data-visible-default="true" data-sort="1">\n${lineRows.join('\n')}\n  </g>`,
      `\n  <g data-layer="graves" data-name="Mock graves (invented)" data-visible-default="false" data-sort="2">\n${graveRows.join('\n')}\n  </g>`,
      '\n</svg>\n',
    );
  return { svg, codes };
}

/**
 * Bounding box of an SVG path `d` made of M/L/C/Z commands. The control points of
 * curves are included, so the box is a little large. That is fine for mock lines.
 *
 * @param {string} d
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number } | null}
 */
function bounds(d) {
  const nums = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (nums.length < 4) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    minX = Math.min(minX, nums[i]);
    maxX = Math.max(maxX, nums[i]);
    minY = Math.min(minY, nums[i + 1]);
    maxY = Math.max(maxY, nums[i + 1]);
  }
  return { minX, minY, maxX, maxY };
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
    const graves = [];
    const storage = createStorage(config.storage);
    const backgroundBuffer = readFileSync(BACKGROUND_FILE);

    await withTenant(pool, tenant.id, async (client) => {
      const asset = await storeAsset(client, {
        tenantId: tenant.id,
        graveyardId: graveyard.id,
        userSub: DEMO_SUB,
        kind: 'background',
        buffer: backgroundBuffer,
        storage,
      });
      const { svg, codes } = demoMapSvg(asset.row.id);
      graves.push(...demoGraves(codes));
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
      for (const entry of ['3.1.4', '29.1.*']) {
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
          grave_code: '3.1.2',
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
