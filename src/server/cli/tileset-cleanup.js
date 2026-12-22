/**
 * Lists or removes background tilesets that no map uses any more.
 *
 *   npm run tilesets:cleanup -- <tenant> <graveyard>           dry run: only lists them
 *   npm run tilesets:cleanup -- <tenant> <graveyard> --apply   removes them
 *
 * A dry run is the default. Run it on staging first.
 */

import { pathToFileURL } from 'node:url';
import path from 'node:path';

export async function main(argv) {
  const [tenant, graveyard, ...flags] = argv;
  if (!tenant || !graveyard) {
    console.error('Usage: tileset-cleanup <tenant-slug-or-id> <graveyard-slug-or-id> [--apply]');
    return 2;
  }
  const apply = flags.includes('--apply');
  const { loadConfig } = await import('../config.js');
  const { createPool } = await import('../db/pool.js');
  const { createStorage } = await import('../storage/index.js');
  const { cleanUpUnusedTilesets } = await import('../maps/tilesetCleanup.js');
  const { resolveGraveyard } = await import('../auth/db.js');

  const config = loadConfig();
  const pool = createPool(config);
  try {
    const target = await resolveGraveyard(pool, tenant, graveyard);
    if (!target) {
      console.error(`No graveyard "${graveyard}" in tenant "${tenant}"`);
      return 1;
    }
    const result = await cleanUpUnusedTilesets(pool, {
      tenantId: target.tenantId,
      graveyardId: target.graveyardId,
      actorSub: 'cli:tileset-cleanup',
      storage: apply ? createStorage(config.storage) : undefined,
      apply,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
