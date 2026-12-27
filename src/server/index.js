import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { configureServer } from './middleware/server.js';
import { createLogger } from './logger.js';
import { createMetrics } from './services/metrics.js';
import { startRetentionSchedule } from './jobs/retention.js';
import { createStorage } from './storage/index.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const logger = createLogger(config.logLevel);
const pool = createPool(config);
const metrics = createMetrics();
const app = buildApp({ config, pool, logger, metrics });

if (!config.retentionDisabled) {
  startRetentionSchedule({
    pool,
    days: config.contactRetentionDays,
    logger,
    tilesetCleanup: { mode: config.unusedTilesetCleanup },
    storage: config.unusedTilesetCleanup === 'remove' ? createStorage(config.storage) : undefined,
  });
}

if (!config.metricsBearerToken && !config.isProduction) {
  logger.warn('METRICS_BEARER_TOKEN is not set; /metrics is open in this environment');
}

let discovery;

const server = configureServer(
  app.listen(config.port, async () => {
    logger.info({ port: config.port }, 'Sigma listening');

    // Initialize Tunnus discovery self-registration if enabled
    if (config.tunnus.enabled && config.auth.oidc.clientId && config.auth.oidc.clientSecret) {
      try {
        const { startServiceDiscovery } = await import('@tunnus/discovery');
        discovery = await startServiceDiscovery({
          tunnusUrl: config.tunnus.url,
          clientId: config.auth.oidc.clientId,
          clientSecret: config.auth.oidc.clientSecret,
          service: {
            id: 'sigma',
            name: 'Sigma — Graveyard Mapper',
            type: 'signage',
            venue: 'parish-wide',
            endpoint_url: config.baseUrl,
            ui_url: config.baseUrl,
            mcp_url: `${config.baseUrl}/mcp`,
            openapi_url: `${config.baseUrl}/api/openapi.json`,
            auth: {
              type: 'oidc',
              client_id: config.auth.oidc.clientId,
            },
            capabilities: ['search', 'export_target'],
            metadata: {
              description: 'Trace graveyard plans and publish searchable grave locations',
              pipeline: 'primary',
            },
          },
          environment: config.tunnus.environment,
          heartbeatIntervalSec: 60,
          autoDeregisterOnShutdown: true,
          logger,
        });
        logger.info('Registered with Tunnus discovery');
      } catch (err) {
        logger.warn(
          { err },
          'Tunnus discovery registration failed; continuing without registration',
        );
      }
    }
  }),
);

let shuttingDown = false;
/** @param {string} signal */
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close(async () => {
    // Discovery client will auto-deregister on shutdown if autoDeregisterOnShutdown=true
    if (discovery?.dispose) {
      try {
        await discovery.dispose();
      } catch (err) {
        logger.warn({ err }, 'Error deregistering from Tunnus discovery during shutdown');
      }
    }
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
