import express, { Router } from 'express';
import { uploadLimit } from '../middleware/uploadLimit.js';
import multer from 'multer';
import { z } from 'zod';
import { record } from '../audit/audit.js';
import { requireRight } from '../auth/middleware.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import { findAdapter } from '../import/adapters/index.js';
import {
  DECISIONS,
  commitRun,
  createDryRun,
  discardRun,
  getRun,
  listMissing,
  loadAdapterConfig,
  setDecisions,
} from '../import/importer.js';
import {
  addDeniedCode,
  listDeniedCodes,
  listGraves,
  removeDeniedCode,
  setGraveStatus,
} from '../graves/service.js';
import { locateGrave, missingLines } from '../search/locate.js';
import { parseGraveCode } from '../../shared/svg/index.js';
import { parseDenyEntry } from '../graves/denied.js';

/** Largest source file accepted for an import. */
export const IMPORT_FILE_LIMIT = 5 * 1024 * 1024;

const statusSchema = z.object({ status: z.enum(['active', 'hidden']) });
const deniedSchema = z.object({
  grave_code: z.string().min(1).max(60),
  reason: z.string().trim().max(200).default(''),
});
const importFieldsSchema = z.object({
  adapter: z.string().regex(/^[a-z0-9-]{1,40}$/),
  type: z.enum(['additive', 'replacing', 'full']),
});
const decisionsSchema = z.union([
  z.object({
    decisions: z
      .array(z.object({ grave_id: z.uuid(), decision: z.enum(DECISIONS) }))
      .min(1)
      .max(1000),
  }),
  z.object({
    all: z.literal(true),
    decision: z.enum(DECISIONS),
    filter: z.enum(['undecided', 'all']).default('all'),
  }),
]);

/**
 * Keyset cursor for the missing list: base64url of [grave_code, grave_id].
 *
 * @param {string | undefined} value
 * @returns {[string, string] | null}
 */
function missingCursor(value) {
  if (value === undefined || value === '') return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      /^[0-9a-f-]{36}$/.test(parsed[1])
    ) {
      return [parsed[0], parsed[1]];
    }
  } catch {
    /* fall through */
  }
  throw new HttpError(400, 'cursor is not valid');
}

/**
 * Normalised deny-list entry (a grave code or a wildcard), or 400.
 *
 * @param {unknown} input
 * @returns {string}
 */
function denyEntryOrThrow(input) {
  const parsed = parseDenyEntry(input);
  if (!parsed.ok) throw new HttpError(400, `grave_code: ${parsed.message}`);
  return parsed.value;
}

/**
 * @template T
 * @param {z.ZodType<T>} schema
 * @param {unknown} body
 * @returns {T}
 */
function parseBody(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'} ${issue.message}`)
      .join('; ');
    throw new HttpError(400, message);
  }
  return result.data;
}

/** @param {string} name */
function adapterParam(name) {
  const adapter = findAdapter(name);
  if (!adapter) throw new HttpError(404, 'Unknown import adapter');
  return adapter;
}

/** @param {string} value @returns {number} */
function positiveIntParam(value, label) {
  if (value === undefined || value === '') return undefined;
  if (!/^[1-9]\d{0,8}$/.test(value))
    throw new HttpError(400, `${label} must be a positive integer`);
  return Number(value);
}

/**
 * Accepts one multipart file field with a byte limit. Maps multer errors to
 * 413 and 400 responses.
 *
 * @param {string} field
 * @param {number} maxBytes
 * @returns {import('express').RequestHandler}
 */
function singleFile(field, maxBytes) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 10 },
  }).single(field);
  return (req, res, next) =>
    upload(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'File is too large'));
      if (err instanceof multer.MulterError) return next(new HttpError(400, 'Invalid upload'));
      return next(err);
    });
}

/**
 * Grave, deny-list, import and adapter-config routes. Mounted inside the admin
 * router, which requires a signed-in user and a same-origin request for writes.
 *
 * @param {{ pool: import('pg').Pool }} deps
 * @returns {import('express').Router}
 */
export function createGraveRouter({ pool }) {
  const router = Router();
  const base = '/t/:tenant/g/:graveyard';
  const view = requireRight(pool, 'view', { graveyardParam: 'graveyard' });
  const graves = requireRight(pool, 'graves', { graveyardParam: 'graveyard' });
  const importRight = requireRight(pool, 'import', { graveyardParam: 'graveyard' });
  const admin = requireRight(pool, 'admin', { graveyardParam: 'graveyard' });

  /** Runs a handler and forwards errors. */
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

  // Where a grave code is on the map, for staff. Same shape as the public
  // locate, plus `reason` and the grave rows (names included).
  router.get(
    `${base}/locate/:code`,
    view,
    handle(async (req, res) => {
      const parsed = parseGraveCode(req.params.code);
      if (!parsed.ok) throw new HttpError(400, `code: ${parsed.message}`);
      const located = await withTenant(pool, req.tenant.id, (client) =>
        locateGrave(client, req.graveyard.id, parsed.value, { staff: true }),
      );
      res.json(located);
    }),
  );

  // Graves whose line is missing from the latest published map.
  router.get(
    `${base}/graves/missing-lines`,
    view,
    handle(async (req, res) => {
      const lines = await withTenant(pool, req.tenant.id, (client) =>
        missingLines(client, req.graveyard.id),
      );
      res.json({ lines });
    }),
  );

  // Adapter configuration (admin).

  router.get(
    `${base}/import-config/:adapter`,
    admin,
    handle(async (req, res) => {
      const adapter = adapterParam(req.params.adapter);
      const result = await withTenant(pool, req.tenant.id, (client) =>
        loadAdapterConfig(client, req.graveyard.id, adapter),
      );
      res.json({ adapter: adapter.name, config: result.config, stored: result.stored });
    }),
  );

  router.put(
    `${base}/import-config/:adapter`,
    admin,
    express.json({ limit: '20kb' }),
    handle(async (req, res) => {
      const adapter = adapterParam(req.params.adapter);
      const parsed = adapter.configSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(
          400,
          parsed.error.issues.map((i) => `${i.path.join('.') || 'config'} ${i.message}`).join('; '),
        );
      }
      const config = parsed.data;
      await withTenant(pool, req.tenant.id, async (client) => {
        const before = await loadAdapterConfig(client, req.graveyard.id, adapter);
        await client.query(
          `INSERT INTO import_adapter_config (tenant_id, graveyard_id, adapter, config, updated_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (graveyard_id, adapter)
           DO UPDATE SET config = EXCLUDED.config, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [req.tenant.id, req.graveyard.id, adapter.name, JSON.stringify(config), req.user.sub],
        );
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'import.config_update',
          target: adapter.name,
          before: before.stored ? before.config : null,
          after: config,
        });
      });
      res.json({ adapter: adapter.name, config, stored: true });
    }),
  );

  // Import runs.

  router.post(
    `${base}/imports`,
    importRight,
    uploadLimit,
    singleFile('file', IMPORT_FILE_LIMIT),
    handle(async (req, res) => {
      const fields = parseBody(importFieldsSchema, req.body);
      const adapter = adapterParam(fields.adapter);
      if (!req.file) throw new HttpError(400, 'file is required');
      const removedClient = removedClientHeader(req.get('X-Sigma-Removed-Client'));
      const report = await withTenant(pool, req.tenant.id, (client) =>
        createDryRun(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          adapterName: adapter.name,
          type: fields.type,
          buffer: req.file.buffer,
          removedClient,
        }),
      );
      res.status(201).json(report);
    }),
  );

  router.get(
    `${base}/imports/:id`,
    importRight,
    handle(async (req, res) => {
      const report = await withTenant(pool, req.tenant.id, (client) =>
        getRun(client, req.graveyard.id, uuidParam(req.params.id)),
      );
      res.json(report);
    }),
  );

  router.get(
    `${base}/imports/:id/missing`,
    importRight,
    handle(async (req, res) => {
      const filter = req.query.filter === 'all' ? 'all' : 'undecided';
      const page = await withTenant(pool, req.tenant.id, (client) =>
        listMissing(client, {
          graveyardId: req.graveyard.id,
          runId: uuidParam(req.params.id),
          filter,
          cursor: missingCursor(
            typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
          ),
        }),
      );
      res.json({
        items: page.items,
        next_cursor: page.next_cursor
          ? Buffer.from(JSON.stringify(page.next_cursor)).toString('base64url')
          : null,
      });
    }),
  );

  router.post(
    `${base}/imports/:id/missing/decisions`,
    importRight,
    handle(async (req, res) => {
      const body = parseBody(decisionsSchema, req.body);
      const result = await withTenant(pool, req.tenant.id, (client) =>
        setDecisions(client, {
          graveyardId: req.graveyard.id,
          runId: uuidParam(req.params.id),
          userSub: req.user.sub,
          decisions: body.decisions,
          all: body.all ? { decision: body.decision, filter: body.filter } : undefined,
        }),
      );
      res.json(result);
    }),
  );

  router.post(
    `${base}/imports/:id/commit`,
    importRight,
    handle(async (req, res) => {
      const result = await withTenant(pool, req.tenant.id, (client) =>
        commitRun(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          runId: uuidParam(req.params.id),
          userSub: req.user.sub,
        }),
      );
      res.json(result);
    }),
  );

  router.post(
    `${base}/imports/:id/discard`,
    importRight,
    handle(async (req, res) => {
      const result = await withTenant(pool, req.tenant.id, (client) =>
        discardRun(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          runId: uuidParam(req.params.id),
          userSub: req.user.sub,
        }),
      );
      res.json(result);
    }),
  );

  // Grave records.

  router.get(
    `${base}/graves`,
    view,
    handle(async (req, res) => {
      const filters = {
        q: typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : undefined,
        section:
          typeof req.query.section === 'string' && req.query.section !== ''
            ? req.query.section
            : undefined,
        line: positiveIntParam(req.query.line, 'line'),
        status: req.query.status === undefined ? undefined : statusFilter(req.query.status),
        cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      };
      if (filters.section !== undefined && !/^[A-Za-z0-9]{1,20}$/.test(filters.section)) {
        throw new HttpError(400, 'section must be a letter-digit label');
      }
      const body = await withTenant(pool, req.tenant.id, (client) =>
        listGraves(client, req.graveyard.id, filters),
      );
      res.json(body);
    }),
  );

  router.patch(
    `${base}/graves/:id`,
    graves,
    express.json({ limit: '2kb' }),
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const body = parseBody(statusSchema, req.body);
      const result = await withTenant(pool, req.tenant.id, async (client) => {
        const changed = await setGraveStatus(client, req.graveyard.id, id, body.status);
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'grave.status',
          target: id,
          before: { status: changed.before },
          after: { status: changed.after },
        });
        return changed;
      });
      res.json({ id, status: result.after });
    }),
  );

  // Deny list.

  router.get(
    `${base}/denied-codes`,
    view,
    handle(async (req, res) => {
      const withCounts = req.query.with_counts === '1';
      const codes = await withTenant(pool, req.tenant.id, (client) =>
        listDeniedCodes(client, req.graveyard.id, { withCounts }),
      );
      res.json({ denied_codes: codes });
    }),
  );

  router.post(
    `${base}/denied-codes`,
    graves,
    express.json({ limit: '4kb' }),
    handle(async (req, res) => {
      const body = parseBody(deniedSchema, req.body);
      const code = denyEntryOrThrow(body.grave_code);
      const result = await withTenant(pool, req.tenant.id, async (client) => {
        const added = await addDeniedCode(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          code,
          reason: body.reason,
          userSub: req.user.sub,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'deny.add',
          target: code,
          after: { hidden: added.hidden },
        });
        return added;
      });
      res.status(201).json({ denied_code: result.denied, hidden: result.hidden });
    }),
  );

  router.delete(
    `${base}/denied-codes/:code`,
    graves,
    handle(async (req, res) => {
      const code = denyEntryOrThrow(req.params.code);
      await withTenant(pool, req.tenant.id, async (client) => {
        await removeDeniedCode(client, req.graveyard.id, code);
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'deny.remove',
          target: code,
        });
      });
      res.status(204).end();
    }),
  );

  return router;
}

/** @param {unknown} value */
function statusFilter(value) {
  if (value === 'active' || value === 'hidden') return value;
  throw new HttpError(400, 'status must be active or hidden');
}

/** @param {unknown} value @returns {string} */
function uuidParam(value) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new HttpError(404, 'Not found');
  }
  return value;
}

/** @param {string | undefined} value @returns {number} */
function removedClientHeader(value) {
  if (value === undefined) return 0;
  if (!/^\d{1,7}$/.test(value)) throw new HttpError(400, 'X-Sigma-Removed-Client must be a count');
  return Number(value);
}
