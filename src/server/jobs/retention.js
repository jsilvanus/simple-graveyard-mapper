import { deleteExpiredOAuthRows } from '../oauth/store.js';
/**
 * Contact-data retention (P10, docs/implementation-plan.md section 8). Closed
 * hide requests and error reports lose their owner contact data (and the staff
 * note, which may describe the owner) once `days` have passed since they were
 * handled. contact_cleared_at records when. Runs for every tenant, one tenant
 * transaction each, so row-level security still applies.
 *
 * Run in-process once a day (startRetentionSchedule, unless RETENTION_DISABLED=true)
 * or from the command line: npm run job:retention
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withPlatformAdmin } from '../auth/db.js';
import { withTenant } from '../db/withTenant.js';
import { deleteExpiredSessions } from '../auth/session.js';
import { clearOldAiSuggestions } from '../ai/runs.js';
import { cleanUpUnusedTilesets } from '../maps/tilesetCleanup.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The instant before which a handled request's contact data is due for removal.
 *
 * @param {Date} now
 * @param {number} days
 * @returns {Date}
 */
export function retentionCutoff(now, days) {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * Clears contact fields on closed rows handled before the cutoff.
 *
 * @param {import('pg').Pool} pool
 * @param {{ now?: Date, days?: number }} [options]
 * @returns {Promise<{ hide_requests: number, error_reports: number }>} rows cleared
 */
export async function clearExpiredContacts(pool, { now = new Date(), days = 30 } = {}) {
  const cutoff = retentionCutoff(now, days);
  const { rows: tenants } = await withPlatformAdmin(pool, (client) =>
    client.query('SELECT id FROM tenants ORDER BY slug'),
  );
  const cleared = { hide_requests: 0, error_reports: 0 };
  for (const tenant of tenants) {
    const counts = await withTenant(pool, tenant.id, async (client) => {
      const hide = await client.query(
        `UPDATE hide_requests
            SET contact_email = NULL, contact_phone = NULL, staff_note = NULL,
                contact_cleared_at = $2
          WHERE status <> 'open' AND handled_at <= $1 AND contact_cleared_at IS NULL`,
        [cutoff, now],
      );
      const errors = await client.query(
        `UPDATE error_reports
            SET contact_email = NULL, staff_note = NULL, contact_cleared_at = $2
          WHERE status = 'closed' AND handled_at <= $1 AND contact_cleared_at IS NULL`,
        [cutoff, now],
      );
      return { hide_requests: hide.rowCount ?? 0, error_reports: errors.rowCount ?? 0 };
    });
    cleared.hide_requests += counts.hide_requests;
    cleared.error_reports += counts.error_reports;
  }
  return cleared;
}

/**
 * Unused background tilesets, every graveyard of every tenant.
 * mode: 'off' does nothing, 'list' only reports what remove would delete,
 * 'remove' deletes it. Each graveyard runs on its own, so one failure does not stop the others.
 *
 * @param {import('pg').Pool} pool
 * @param {{ mode: 'off'|'list'|'remove', storage?: object, now?: Date }} options
 * @returns {Promise<{ mode: string, graveyards: number, candidates: number, removed: number, errors: number }>}
 */
export async function runUnusedTilesetCleanup(pool, { mode, storage, logger }) {
  const summary = { mode, graveyards: 0, candidates: 0, removed: 0, errors: 0 };
  if (mode === 'off') return summary;
  const { rows: tenants } = await withPlatformAdmin(pool, (client) =>
    client.query('SELECT id FROM tenants ORDER BY slug'),
  );
  for (const tenant of tenants) {
    const { rows: graveyards } = await withTenant(pool, tenant.id, (client) =>
      client.query('SELECT id FROM graveyards ORDER BY name'),
    );
    for (const graveyard of graveyards) {
      summary.graveyards += 1;
      try {
        const result = await cleanUpUnusedTilesets(pool, {
          tenantId: tenant.id,
          graveyardId: graveyard.id,
          actorSub: 'job:retention',
          storage,
          apply: mode === 'remove',
        });
        summary.candidates += result.candidates.length;
        summary.removed += result.removedTilesets.length;
        if (result.candidates.length > 0) {
          logger?.info(
            {
              mode,
              graveyardId: graveyard.id,
              tilesets: result.candidates.map((c) => ({ id: c.id, tiles: c.tile_count })),
              removed: result.removedTilesets,
            },
            'unused background tilesets',
          );
        }
      } catch (err) {
        summary.errors += 1;
        logger?.error({ err, graveyardId: graveyard.id }, 'unused tileset cleanup failed');
      }
    }
  }
  return summary;
}

/**
 * Starts the daily run. The first run is a minute after start-up. Timers are
 * unref'd so they never keep the process alive on their own.
 *
 * @param {{ pool: import('pg').Pool, days: number, logger?: import('pino').Logger, intervalMs?: number, firstDelayMs?: number }} options
 * @returns {() => void} stop function
 */
export function startRetentionSchedule({
  pool,
  days,
  logger,
  intervalMs = DAY_MS,
  firstDelayMs = 60_000,
  tilesetCleanup = { mode: 'list' },
  storage,
}) {
  const run = () =>
    clearExpiredContacts(pool, { days })
      .then(async (cleared) => {
        // MCP codes and tokens past their expiry (P12c) go in the same daily run.
        const oauth = await deleteExpiredOAuthRows(pool);
        const sessions = await deleteExpiredSessions(pool);
        const aiSuggestions = await clearOldAiSuggestions(pool);
        const tilesets = await runUnusedTilesetCleanup(pool, {
          mode: tilesetCleanup.mode,
          storage,
          logger,
        });
        logger?.info({ cleared, oauth, sessions, aiSuggestions, tilesets }, 'retention ran');
      })
      .catch((err) => logger?.error({ err }, 'contact retention failed'));
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, intervalMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

// Command line: npm run job:retention
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { loadConfig } = await import('../config.js');
  const { createPool } = await import('../db/pool.js');
  const config = loadConfig();
  const pool = createPool(config);
  try {
    const cleared = await clearExpiredContacts(pool, { days: config.contactRetentionDays });
    const oauth = await deleteExpiredOAuthRows(pool);
    const sessions = await deleteExpiredSessions(pool);
    const aiSuggestions = await clearOldAiSuggestions(pool);
    const { createStorage } = await import('../storage/index.js');
    const mode = config.unusedTilesetCleanup;
    const tilesets = await runUnusedTilesetCleanup(pool, {
      mode,
      storage: mode === 'remove' ? createStorage(config.storage) : undefined,
    });
    console.log(
      JSON.stringify({
        cleared,
        oauth,
        sessions,
        aiSuggestions,
        tilesets,
        days: config.contactRetentionDays,
      }),
    );
  } finally {
    await pool.end();
  }
}
