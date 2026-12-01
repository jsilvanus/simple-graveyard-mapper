import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createPool } from '../db/pool.js';
import { createTenant } from '../services/tenancy.js';
import { describeError } from './shared.js';

/** @returns {Promise<number>} process exit code */
async function main() {
  const { values } = parseArgs({
    options: { slug: { type: 'string' }, name: { type: 'string' } },
    strict: true,
  });
  if (!values.slug || !values.name) {
    console.error('Usage: npm run tenant:create -- --slug <slug> --name "<name>"');
    return 2;
  }

  const pool = createPool(loadConfig());
  try {
    const tenant = await createTenant(pool, { slug: values.slug, name: values.name });
    console.log(`Tenant created: ${tenant.slug} (${tenant.id})`);
    return 0;
  } catch (err) {
    console.error(describeError(err));
    return 1;
  } finally {
    await pool.end();
  }
}

process.exitCode = await main();
