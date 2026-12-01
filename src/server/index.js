import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { configureServer } from './middleware/server.js';
import { createLogger } from './logger.js';
import { createMetrics } from './services/metrics.js';
import { startRetentionSchedule } from './jobs/retention.js';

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
  startRetentionSchedule({ pool, days: config.contactRetentionDays, logger });
}

if (!config.metricsBearerToken && !config.isProduction) {
  logger.warn('METRICS_BEARER_TOKEN is not set; /metrics is open in this environment');
}

const server = configureServer(
  app.listen(config.port, () => {
    logger.info({ port: config.port }, 'Sigma listening');
  }),
);

let shuttingDown = false;
/** @param {string} signal */
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close(async () => {
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
