import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { createGraveyard } from '../services/tenancy.js';
import { describeError } from './shared.js';

/** @returns {Promise<number>} process exit code */
async function main() {
  const { values } = parseArgs({
    options: {
      tenant: { type: 'string' },
      slug: { type: 'string' },
      name: { type: 'string' },
      sort: { type: 'string', default: '0' },
    },
    strict: true,
  });
  if (!values.tenant || !values.slug || !values.name) {
    console.error(
      'Usage: npm run graveyard:create -- --tenant <tenant-slug> --slug <slug> --name "<name>" [--sort <n>]',
    );
    return 2;
  }

  const pool = createPool(loadConfig());
  try {
    const graveyard = await createGraveyard(pool, {
      tenantSlug: values.tenant,
      slug: values.slug,
      name: values.name,
      sort: Number(values.sort),
    });
    console.log(`Graveyard created: ${graveyard.slug} (${graveyard.id})`);
    return 0;
  } catch (err) {
    console.error(describeError(err));
    return 1;
  } finally {
    await pool.end();
  }
}

process.exitCode = await main();
