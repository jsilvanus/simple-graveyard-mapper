/**
 * Environment contract for Sigma (docs/implementation-plan.md, section 2).
 *
 * loadConfig() validates every variable up front and throws a ConfigError that
 * lists all problems at once, so a misconfigured deploy fails at start-up.
 */

import { listedPrice } from './ai/prices.js';

const NODE_ENVS = ['development', 'test', 'production'];
const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AUTH_MODES = ['oidc', 'local', 'both', 'dev'];
const STORAGE_DRIVERS = ['local', 's3'];
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];
const DEV_SESSION_SECRET = 'development-only-session-secret-not-for-production';

export class ConfigError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * @param {Record<string, string | undefined>} [env] defaults to process.env
 * @returns {Readonly<object>} validated, frozen configuration
 */
export function loadConfig(env = process.env) {
  /** @type {string[]} */
  const problems = [];

  const read = (key) => {
    const value = env[key];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  };

  const readInt = (key, fallback, { min, max }) => {
    const raw = read(key);
    if (raw === undefined) return fallback;
    const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      problems.push(`${key} must be a whole number from ${min} to ${max}`);
      return fallback;
    }
    return value;
  };

  const readOneOf = (key, allowed, fallback) => {
    const raw = read(key);
    if (raw === undefined) return fallback;
    if (!allowed.includes(raw)) {
      problems.push(`${key} must be one of: ${allowed.join(', ')}`);
      return fallback;
    }
    return raw;
  };

  const readUrl = (key) => {
    const raw = read(key);
    if (raw === undefined) return undefined;
    let valid = false;
    try {
      const url = new URL(raw);
      valid = url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      valid = false;
    }
    if (!valid) {
      problems.push(`${key} must be an http(s) URL`);
      return undefined;
    }
    return raw.replace(/\/+$/, '');
  };

  const readBool = (key, fallback) => {
    const raw = read(key);
    if (raw === undefined) return fallback;
    const lower = raw.toLowerCase();
    if (['true', '1', 'yes'].includes(lower)) return true;
    if (['false', '0', 'no'].includes(lower)) return false;
    problems.push(`${key} must be true or false`);
    return fallback;
  };

  const nodeEnv = readOneOf('NODE_ENV', NODE_ENVS, 'development');
  const isProduction = nodeEnv === 'production';

  const port = readInt('PORT', 3000, { min: 1, max: 65535 });
  const logLevel = readOneOf('LOG_LEVEL', LOG_LEVELS, 'info');
  const baseUrl = readUrl('BASE_URL') ?? (isProduction ? undefined : 'http://localhost:3000');
  if (isProduction && !baseUrl) problems.push('BASE_URL is required in production');

  const databaseUrl = read('DATABASE_URL');
  const dbUser = read('DB_USER');
  const dbPassword = read('DB_PASSWORD');
  if (!databaseUrl && (!dbUser || !dbPassword)) {
    problems.push('Set DATABASE_URL, or both DB_USER and DB_PASSWORD');
  }
  const database = Object.freeze({
    url: databaseUrl,
    host: read('DB_HOST') ?? 'localhost',
    port: readInt('DB_PORT', 5432, { min: 1, max: 65535 }),
    user: dbUser,
    password: dbPassword,
    name: read('DB_NAME') ?? 'sigma',
  });

  let sessionSecret = read('SESSION_SECRET');
  if (!sessionSecret) {
    if (isProduction) problems.push('SESSION_SECRET is required in production');
    else sessionSecret = DEV_SESSION_SECRET;
  } else if (isProduction && sessionSecret.length < 32) {
    problems.push('SESSION_SECRET must be at least 32 characters in production');
  }

  const authMode = readOneOf('AUTH_MODE', AUTH_MODES, isProduction ? undefined : 'dev');
  if (!authMode) {
    problems.push(`AUTH_MODE is required in production (one of: ${AUTH_MODES.join(', ')})`);
  }
  if (authMode === 'dev' && isProduction) {
    problems.push('AUTH_MODE=dev is refused in production');
  }

  const adminPassword = read('ADMIN_PASSWORD');
  if (authMode === 'local' || authMode === 'both') {
    if (!adminPassword) {
      problems.push(`ADMIN_PASSWORD is required when AUTH_MODE is ${authMode}`);
    } else if (isProduction && adminPassword.length < 12) {
      problems.push('ADMIN_PASSWORD must be at least 12 characters in production');
    }
  }

  const oidc = Object.freeze({
    issuer: read('OIDC_ISSUER'),
    clientId: read('OIDC_CLIENT_ID'),
    clientSecret: read('OIDC_CLIENT_SECRET'),
    groupsClaim: read('OIDC_GROUPS_CLAIM') ?? 'groups',
    groupPrefix: read('OIDC_GROUP_PREFIX') ?? 'parish/',
    platformAdminGroup: read('OIDC_PLATFORM_ADMIN_GROUP'),
  });
  if (authMode === 'oidc' || authMode === 'both') {
    if (!oidc.issuer) problems.push(`OIDC_ISSUER is required when AUTH_MODE is ${authMode}`);
    if (!oidc.clientId) problems.push(`OIDC_CLIENT_ID is required when AUTH_MODE is ${authMode}`);
    if (!oidc.clientSecret) {
      problems.push(`OIDC_CLIENT_SECRET is required when AUTH_MODE is ${authMode}`);
    }
  }

  if (oidc.issuer) {
    let issuerOk = false;
    try {
      const issuerUrl = new URL(oidc.issuer);
      issuerOk =
        issuerUrl.protocol === 'https:' || (issuerUrl.protocol === 'http:' && !isProduction);
    } catch {
      issuerOk = false;
    }
    if (!issuerOk) {
      problems.push('OIDC_ISSUER must be an https URL (plain http is allowed outside production)');
    }
  }

  const mcpOauthIssuerRaw = read('MCP_OAUTH_ISSUER');
  if (mcpOauthIssuerRaw) {
    let issuerOk = false;
    try {
      const issuerUrl = new URL(mcpOauthIssuerRaw);
      issuerOk =
        issuerUrl.protocol === 'https:' || (issuerUrl.protocol === 'http:' && !isProduction);
    } catch {
      issuerOk = false;
    }
    if (!issuerOk) {
      problems.push(
        'MCP_OAUTH_ISSUER must be an https URL (plain http is allowed outside production)',
      );
    }
  }
  const mcpOauthIssuer = (mcpOauthIssuerRaw ?? oidc.issuer)?.replace(/\/+$/, '');

  const storageDriver = readOneOf('STORAGE_DRIVER', STORAGE_DRIVERS, 'local');
  const s3 = Object.freeze({
    endpoint: read('S3_ENDPOINT'),
    region: read('S3_REGION'),
    bucket: read('S3_BUCKET'),
    accessKeyId: read('S3_ACCESS_KEY_ID'),
    secretAccessKey: read('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: readBool('S3_FORCE_PATH_STYLE', false),
  });
  if (storageDriver === 's3') {
    if (!s3.bucket) problems.push('S3_BUCKET is required when STORAGE_DRIVER=s3');
    if (!s3.region) problems.push('S3_REGION is required when STORAGE_DRIVER=s3');
    if (Boolean(s3.accessKeyId) !== Boolean(s3.secretAccessKey)) {
      problems.push('S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together');
    }
  }

  const corsOrigins = (read('CORS_ORIGINS') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  for (const origin of corsOrigins) {
    let exact = false;
    try {
      exact = new URL(origin).origin === origin;
    } catch {
      exact = false;
    }
    if (!exact) {
      problems.push(
        `CORS_ORIGINS entry "${origin}" must be an exact origin such as https://example.org`,
      );
    }
  }

  const metricsBearerToken = read('METRICS_BEARER_TOKEN');
  if (metricsBearerToken && metricsBearerToken.length < 16) {
    problems.push('METRICS_BEARER_TOKEN must be at least 16 characters');
  }

  const contactRetentionDays = readInt('CONTACT_RETENTION_DAYS', 30, { min: 1, max: 3650 });

  // Number of reverse proxies in front of the app (Traefik, nginx). The rate limit
  // and req.ip use the client address the proxy passed on. 0 trusts no header.
  const trustProxyHops = readInt('TRUST_PROXY_HOPS', 0, { min: 0, max: 10 });

  const mailRelayUrl = readUrl('MAIL_RELAY_URL');
  const mailRelayToken = read('MAIL_RELAY_TOKEN');
  if (Boolean(mailRelayUrl) !== Boolean(mailRelayToken)) {
    problems.push('MAIL_RELAY_URL and MAIL_RELAY_TOKEN must be set together');
  }
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const mailFrom = read('MAIL_FROM');
  if (mailFrom && !emailPattern.test(mailFrom)) problems.push('MAIL_FROM must be an email address');
  // Comma-separated list of staff addresses for the new-request notice.
  const staffNotifyEmail = read('STAFF_NOTIFY_EMAIL');
  const staffRecipients = (staffNotifyEmail ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address.length > 0);
  if (staffRecipients.some((address) => !emailPattern.test(address))) {
    problems.push('STAFF_NOTIFY_EMAIL must be one or more comma-separated email addresses');
  }
  const retentionDisabled = readBool('RETENTION_DISABLED', false);
  // Daily cleanup of background tilesets no map uses any more: off, list (default), remove.
  const unusedTilesetCleanup = (read('UNUSED_TILESET_CLEANUP') ?? 'list').trim().toLowerCase();
  if (!['off', 'list', 'remove'].includes(unusedTilesetCleanup)) {
    problems.push('UNUSED_TILESET_CLEANUP must be off, list or remove');
  }
  const gatePassword = read('GATE_PASSWORD');

  // Discovery registration defaults on in production when TUNNUS_URL is set, and
  // elsewhere when an OIDC client is configured. Without credentials, outside
  // production, it stays off so dev and test runs need no Tunnus client.
  const discoveryDefault = isProduction
    ? !!read('TUNNUS_URL')
    : !!oidc.clientId && !!oidc.clientSecret;
  const discoveryEnabled = readBool('DISCOVERY_ENABLED', discoveryDefault);
  const tunnus = Object.freeze({
    url: readUrl('TUNNUS_URL') ?? 'https://tunnus.riihimaenseurakunta.fi',
    enabled: discoveryEnabled,
    environment: read('DISCOVERY_ENVIRONMENT'),
  });
  if (discoveryEnabled && !oidc.clientId) {
    problems.push('OIDC_CLIENT_ID is required when discovery registration is enabled');
  }
  if (discoveryEnabled && !oidc.clientSecret) {
    problems.push('OIDC_CLIENT_SECRET is required when discovery registration is enabled');
  }

  // AI grave mapping (docs/ai-mapping.md). The key is only read here; it is never
  // echoed into a problem message, a log line or a response.
  const readDecimal = (key, fallback, { max }) => {
    const raw = read(key);
    if (raw === undefined) return fallback;
    const value = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isFinite(value) || value <= 0 || value > max) {
      problems.push(`${key} must be a positive number up to ${max}`);
      return fallback;
    }
    return value;
  };

  const aiApiKey = read('ANTHROPIC_API_KEY');
  const aiModel = read('AI_MODEL') ?? 'claude-opus-5-6';
  if (aiModel.length > 100) problems.push('AI_MODEL must be at most 100 characters');
  const aiEffort = readOneOf('AI_EFFORT', AI_EFFORTS, 'medium');
  const aiCropPx = readInt('AI_CROP_PX', 1400, { min: 600, max: 1900 });
  const aiCropOverlapPx = readInt('AI_CROP_OVERLAP_PX', 350, { min: 0, max: 600 });
  if (aiCropOverlapPx >= aiCropPx / 2) {
    problems.push('AI_CROP_OVERLAP_PX must be less than half of AI_CROP_PX');
  }
  const aiMaxRunUsd = readDecimal('AI_MAX_RUN_USD', 2, { max: 1000 });
  const aiMonthlyUsd = readDecimal('AI_MONTHLY_USD', 20, { max: 1000 });

  const priceInputRaw = read('AI_PRICE_INPUT_USD');
  const priceOutputRaw = read('AI_PRICE_OUTPUT_USD');
  if (Boolean(priceInputRaw) !== Boolean(priceOutputRaw)) {
    problems.push('AI_PRICE_INPUT_USD and AI_PRICE_OUTPUT_USD must be set together');
  }
  const priceOverride =
    priceInputRaw && priceOutputRaw
      ? {
          input: readDecimal('AI_PRICE_INPUT_USD', 0, { max: 1000 }),
          output: readDecimal('AI_PRICE_OUTPUT_USD', 0, { max: 1000 }),
        }
      : null;
  const aiPrices = priceOverride ?? listedPrice(aiModel);
  if (aiApiKey && !aiPrices) {
    problems.push(
      'AI_MODEL is not in the price table: set AI_PRICE_INPUT_USD and AI_PRICE_OUTPUT_USD',
    );
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    ai: Object.freeze({
      apiKey: aiApiKey,
      model: aiModel,
      effort: aiEffort,
      cropPx: aiCropPx,
      cropOverlapPx: aiCropOverlapPx,
      maxRunUsd: aiMaxRunUsd,
      monthlyUsd: aiMonthlyUsd,
      prices: aiPrices ? Object.freeze({ ...aiPrices }) : null,
    }),
    nodeEnv,
    isProduction,
    port,
    logLevel,
    baseUrl,
    database,
    sessionSecret,
    gatePassword,
    auth: Object.freeze({ mode: authMode, adminPassword, oidc }),
    mcp: Object.freeze({ oauthIssuer: mcpOauthIssuer }),
    tunnus,
    storage: Object.freeze({
      driver: storageDriver,
      localDir: read('STORAGE_LOCAL_DIR') ?? './data/assets',
      s3,
    }),
    corsOrigins: Object.freeze(corsOrigins),
    metricsBearerToken,
    contactRetentionDays,
    trustProxyHops,
    mail: Object.freeze({
      relayUrl: mailRelayUrl,
      relayToken: mailRelayToken,
      from: mailFrom,
      staffNotifyEmail: staffRecipients.length > 0 ? staffRecipients.join(',') : undefined,
    }),
    retentionDisabled,
    unusedTilesetCleanup,
  });
}
