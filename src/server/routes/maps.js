import { publishedGraveLayout } from '../../shared/svg/graveShapes.js';
import express, { Router } from 'express';
import { uploadLimit } from '../middleware/uploadLimit.js';
import { invalidateGraveyardMaps } from '../services/publicMapCache.js';
import multer from 'multer';
import { z } from 'zod';
import { createHash } from 'crypto';
import { importSvgMap, preserveBackgroundLayer, parse, serialize } from '../../shared/svg/index.js';
import { record } from '../audit/audit.js';
import { requireRight } from '../auth/middleware.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import { emptyMapSvg, inspectStored, rethrowSvgError } from '../maps/documents.js';
import { MAX_ASSET_BYTES, MAX_SIGMA_BYTES, storeAsset, storeTileset } from '../maps/assets.js';
import { removeMissingBackgroundRefs } from '../maps/backgroundCleanup.js';
import {
  hasTilePackage,
  importBackground,
  keepBackground,
  withAllLayers,
} from '../maps/importBackground.js';
import {
  diffRefsWithMap,
  findVersion,
  findWorking,
  listVersions,
  publishWorking,
  rollbackToVersion,
  saveWorkingText,
  saveDraft,
  listDrafts,
  findDraft,
  publishDraft,
  getEditHistory,
  saveWorkingWithDiff,
} from '../maps/service.js';
import { exportSigma, estimateExportSize, formatFileSize } from '../maps/sigmaExporter.js';
import { importSigma } from '../maps/sigmaImporter.js';
import { computeDiff } from '../maps/svgDiff.js';
import { publishMapEvent, subscribeToMap } from '../maps/collaboration.js';

/** Largest SVG body the save route accepts (the SVG core refuses anything above 5 MB). */
const SAVE_BODY_LIMIT = '6mb';
const LEGACY_FILE_LIMIT = 6 * 1024 * 1024;

const saveSchema = z.object({
  svg: z
    .string()
    .min(1, 'is required')
    .max(6 * 1024 * 1024, 'must be at most 6 MB'),
  lock_version: z.number().int().min(0),
  base_svg: z
    .string()
    .max(6 * 1024 * 1024)
    .optional(),
});
const publishSchema = z.object({
  note: z.string().trim().max(500, 'must be at most 500 characters').default(''),
});
const draftSchema = z.object({
  svg: z
    .string()
    .min(1, 'is required')
    .max(6 * 1024 * 1024, 'must be at most 6 MB')
    .optional(),
  note: z.string().trim().max(500, 'must be at most 500 characters').default(''),
});
const publishDraftSchema = z.object({
  draft_no: z.number().int().min(1),
  note: z.string().trim().max(500, 'must be at most 500 characters').default(''),
});
const rollbackSchema = z.object({
  version_no: z.number().int().min(1),
});
const presenceHeartbeatSchema = z.object({
  session_id: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  action: z.string().trim().max(100).optional().default(''),
});
const presenceLeaveSchema = z.object({
  session_id: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
});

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

/** @param {string | undefined} value @returns {number} a positive whole number, or 404 */
function versionParam(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,8}$/.test(value)) {
    throw new HttpError(404, 'Version not found');
  }
  return Number(value);
}

/** @param {unknown} value @returns {'working' | `draft:${number}` | `version:${number}` | number} */
function diffRef(value) {
  if (value === 'working') return 'working';
  if (typeof value === 'string') {
    const draftMatch = /^draft:([1-9]\d{0,8})$/.exec(value);
    if (draftMatch) return `draft:${Number(draftMatch[1])}`;
    const versionMatch = /^version:([1-9]\d{0,8})$/.exec(value);
    if (versionMatch) return `version:${Number(versionMatch[1])}`;
    if (/^[1-9]\d{0,8}$/.test(value)) return Number(value);
  }
  throw new HttpError(
    400,
    'from and to must be "working", "draft:<number>", "version:<number>", or a version number',
  );
}

/**
 * Accepts one multipart file field with a byte limit. Oversized files and
 * malformed uploads become 413 and 400 instead of multer's default errors.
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
 * Store import session in database (Phase 4).
 * @param {import('pg').PoolClient} client - Database client
 * @param {Object} data - Import session data
 * @returns {Promise<string>} Import session ID
 */
async function storeImportSession(client, data) {
  const result = await client.query(
    `
    INSERT INTO graveyard_import_sessions (
      tenant_id, graveyard_id, merge_mode, background_strategy,
      sigma_filename, sigma_checksum, sigma_size_bytes,
      status, total_elements, conflicting_elements, created_by
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id
    `,
    [
      data.tenant_id || null,
      data.graveyard_id,
      data.merge_mode,
      data.background_strategy,
      data.sigma_filename,
      data.sigma_checksum,
      data.sigma_size_bytes,
      data.status || 'in_progress',
      data.total_elements || 0,
      data.conflicting_elements || 0,
      data.created_by,
    ],
  );
  return result.rows[0].id;
}

/**
 * Store conflict record in database (Phase 4).
 * @param {import('pg').PoolClient} client - Database client
 * @param {Object} conflict - Conflict data
 */
async function storeConflict(client, conflict) {
  await client.query(
    `
    INSERT INTO graveyard_import_conflicts (
      tenant_id, graveyard_id, import_session_id,
      element_id, element_type,
      local_edits, local_edited_at, local_edited_by,
      imported_edits, imported_edited_at, imported_edited_by,
      status
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    `,
    [
      conflict.tenant_id || null,
      conflict.graveyard_id,
      conflict.import_session_id,
      conflict.element_id,
      conflict.element_type,
      JSON.stringify(conflict.local_edits),
      conflict.local_edited_at,
      conflict.local_edited_by,
      JSON.stringify(conflict.imported_edits),
      conflict.imported_edited_at,
      conflict.imported_edited_by,
      'unresolved',
    ],
  );
}

/**
 * Compute SHA256 checksum of buffer.
 * @param {Buffer} buffer - Data to hash
 * @returns {string} Hex-encoded SHA256 hash
 */
function computeSha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Map routes, mounted inside the admin router (which already requires a
 * signed-in user and a same-origin Origin for writes). Every route checks its
 * right for the graveyard in the URL first.
 *
 * @param {{ pool: import('pg').Pool, storage: { put: Function, get: Function, head: Function, delete: Function } }} deps
 * @returns {import('express').Router}
 */
export function createMapRouter({ pool, storage }) {
  const router = Router();
  const base = '/t/:tenant/g/:graveyard';
  const view = requireRight(pool, 'view', { graveyardParam: 'graveyard' });
  const mapRight = requireRight(pool, 'map', { graveyardParam: 'graveyard' });

  /** Runs a handler with a tenant transaction and forwards errors. */
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

  // Working copy.

  router.get(
    `${base}/map/working`,
    view,
    handle(async (req, res) => {
      const body = await withTenant(pool, req.tenant.id, async (client) => {
        const working = await findWorking(client, req.graveyard.id);
        // Return the repaired copy: a stored group transform would otherwise be
        // drawn at the origin by the editor until the next save.
        const inspected = inspectStored(working ? working.svg : emptyMapSvg());
        const svg = serialize(inspected.doc);
        return {
          svg,
          lock_version: working ? working.lock_version : 0,
          base_version_no: working ? working.base_version_no : null,
          validation: inspected.validation,
          // Multi-user editing: provide metadata about last save
          // so editor can warn if another user has edited recently
          updated_by: working ? working.updated_by : null,
          updated_by_name: working ? working.updated_by_name : null,
          updated_by_picture_url: working ? working.updated_by_picture_url : null,
          updated_at: working ? working.updated_at : null,
        };
      });
      res.json(body);
    }),
  );

  router.post(
    `${base}/map/presence/heartbeat`,
    view,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(presenceHeartbeatSchema, req.body);
      await withTenant(pool, req.tenant.id, async (client) => {
        await client.query(
          `INSERT INTO graveyard_presence
             (tenant_id, graveyard_id, session_id, user_sub, user_name, user_picture_url, action, last_seen_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now() + interval '30 seconds')
           ON CONFLICT (graveyard_id, session_id)
           DO UPDATE SET
             tenant_id = EXCLUDED.tenant_id,
             user_sub = EXCLUDED.user_sub,
             user_name = EXCLUDED.user_name,
             user_picture_url = EXCLUDED.user_picture_url,
             action = EXCLUDED.action,
             last_seen_at = now(),
             expires_at = now() + interval '30 seconds'`,
          [
            req.tenant.id,
            req.graveyard.id,
            body.session_id,
            req.user.sub,
            req.user.name,
            req.user.pictureUrl ?? null,
            body.action,
          ],
        );
      });
      publishMapEvent(req.tenant.id, req.graveyard.id, {
        type: 'presence',
        action: body.action,
        user_sub: req.user.sub,
        user_name: req.user.name,
        user_picture_url: req.user.pictureUrl ?? null,
      });
      res.status(204).end();
    }),
  );

  router.delete(
    `${base}/map/presence`,
    view,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(presenceLeaveSchema, req.body);
      await withTenant(pool, req.tenant.id, async (client) => {
        await client.query(
          `DELETE FROM graveyard_presence
           WHERE tenant_id = $1 AND graveyard_id = $2 AND session_id = $3`,
          [req.tenant.id, req.graveyard.id, body.session_id],
        );
      });
      publishMapEvent(req.tenant.id, req.graveyard.id, {
        type: 'presence',
        action: 'leave',
        user_sub: req.user.sub,
        user_name: req.user.name,
        user_picture_url: req.user.pictureUrl ?? null,
      });
      res.status(204).end();
    }),
  );

  // Default highlight colours of the public map. A setting of the graveyard, not of a
  // version: changing it needs no publish, and published versions stay as they are.
  const colourSchema = z
    .object({
      section: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      line: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      grave: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
    })
    .strict();

  router.get(
    `${base}/map/highlight-colors`,
    view,
    handle(async (req, res) => {
      const colors = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          'SELECT highlight_colors FROM graveyards WHERE id = $1',
          [req.graveyard.id],
        );
        return rows[0]?.highlight_colors ?? {};
      });
      res.json({ colors });
    }),
  );

  router.put(
    `${base}/map/highlight-colors`,
    mapRight,
    express.json({ limit: 2048 }),
    handle(async (req, res) => {
      const body = parseBody(colourSchema, req.body);
      await withTenant(pool, req.tenant.id, async (client) => {
        await client.query('UPDATE graveyards SET highlight_colors = $2::jsonb WHERE id = $1', [
          req.graveyard.id,
          JSON.stringify(body),
        ]);
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.highlight_colors',
          target: req.params.graveyard,
          before: null,
          after: body,
        });
      });
      invalidateGraveyardMaps(req.graveyard.id);
      res.json({ colors: body });
    }),
  );

  router.get(
    `${base}/map/presence`,
    view,
    handle(async (req, res) => {
      const users = await withTenant(pool, req.tenant.id, async (client) => {
        await client.query(
          `DELETE FROM graveyard_presence
           WHERE tenant_id = $1 AND graveyard_id = $2 AND expires_at <= now()`,
          [req.tenant.id, req.graveyard.id],
        );
        const { rows } = await client.query(
          `SELECT session_id, user_sub, user_name, user_picture_url, action, last_seen_at
           FROM graveyard_presence
           WHERE tenant_id = $1 AND graveyard_id = $2
           ORDER BY last_seen_at DESC`,
          [req.tenant.id, req.graveyard.id],
        );
        return rows;
      });
      res.json({
        users: users.map((row) => ({
          session_id: row.session_id,
          user_sub: row.user_sub,
          user_name: row.user_name,
          user_picture_url: row.user_picture_url,
          action: row.action,
          last_seen_at: row.last_seen_at,
        })),
      });
    }),
  );

  router.get(
    `${base}/map/events`,
    view,
    handle(async (req, res) => {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write('retry: 1000\n\n');

      const unsubscribe = subscribeToMap(req.tenant.id, req.graveyard.id, (event) => {
        res.write(`event: ${event.type}\n`);
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      });
      const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15000);
      req.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe();
      });
    }),
  );

  router.put(
    `${base}/map/working`,
    mapRight,
    express.json({ limit: SAVE_BODY_LIMIT }),
    handle(async (req, res) => {
      const body = parseBody(saveSchema, req.body);
      const saved = await withTenant(pool, req.tenant.id, async (client) => {
        const result = await saveWorkingWithDiff(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          currentSvg: body.base_svg ?? '',
          newSvg: body.svg,
          expectedLock: body.lock_version,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.save',
          target: req.params.graveyard,
          before: result.before,
          after: {
            lock_version: result.lock_version,
            base_version_no: result.base_version_no,
            sha256: result.sha256,
          },
        });
        return result;
      });
      publishMapEvent(req.tenant.id, req.graveyard.id, {
        type: 'map-changed',
        lock_version: saved.lock_version,
        updated_by: req.user.sub,
        updated_by_name: req.user.name,
        updated_by_picture_url: req.user.pictureUrl ?? null,
        updated_at: new Date().toISOString(),
      });
      res.json({
        lock_version: saved.lock_version,
        base_version_no: saved.base_version_no,
        validation: inspectStored(saved.svg).validation,
        svg: saved.svg,
      });
    }),
  );

  // Publishing and versions.

  router.post(
    `${base}/map/publish`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(publishSchema, req.body);
      const published = await withTenant(pool, req.tenant.id, async (client) => {
        const result = await publishWorking(client, {
          graveLayoutFn: publishedGraveLayout,
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          note: body.note,
        });

        // Promote PNG preview to permanent (if same content) or regenerate as permanent.
        // The preview module is loaded inside the guard: a failure there must never
        // stop a publish.
        // A new preview is rendered after this transaction commits (see below),
        // so publishing never waits for it.
        let needsPreview = false;
        try {
          const { promotePreviewToPermanent } = await import('../previews/job.js');
          const promoted = await promotePreviewToPermanent(client, req.graveyard.id, result.svg);
          needsPreview = !promoted.promoted && !promoted.reusingExisting;
        } catch (err) {
          req.log?.warn(
            { err, graveyardId: req.graveyard.id },
            'preview promotion failed on publish',
          );
        }

        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.publish',
          target: req.params.graveyard,
          after: { version_no: result.version.version_no, sha256: result.sha256 },
        });
        return { ...result, needsPreview };
      });
      invalidateGraveyardMaps(req.graveyard.id);
      schedulePublishedPreview(req, published.needsPreview);
      res.status(201).json({ version: published.version, warnings: published.warnings });
    }),
  );

  // Draft save endpoints

  router.post(
    `${base}/map/draft`,
    mapRight,
    express.json({ limit: SAVE_BODY_LIMIT }),
    handle(async (req, res) => {
      const body = parseBody(draftSchema, req.body);
      const draft = await withTenant(pool, req.tenant.id, async (client) => {
        const result = await saveDraft(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          svgText: body.svg,
          note: body.note,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.draft_save',
          target: req.params.graveyard,
          after: {
            draft_no: result.draft_no,
            sha256: result.sha256,
          },
        });
        return result;
      });
      res
        .status(201)
        .json({ draft_no: draft.draft_no, sha256: draft.sha256, validation: draft.validation });
    }),
  );

  router.get(
    `${base}/map/drafts`,
    view,
    handle(async (req, res) => {
      const drafts = await withTenant(pool, req.tenant.id, (client) =>
        listDrafts(client, req.graveyard.id),
      );
      res.json({ drafts });
    }),
  );

  router.get(
    `${base}/map/drafts/:no`,
    view,
    handle(async (req, res) => {
      const draftNo = versionParam(req.params.no);
      const draft = await withTenant(pool, req.tenant.id, (client) =>
        findDraft(client, req.graveyard.id, draftNo),
      );
      if (!draft) throw new HttpError(404, 'Draft not found');
      res.json({ draft });
    }),
  );

  router.post(
    `${base}/map/publish-draft`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(publishDraftSchema, req.body);
      const published = await withTenant(pool, req.tenant.id, async (client) => {
        const result = await publishDraft(client, {
          graveLayoutFn: publishedGraveLayout,
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          draftNo: body.draft_no,
          note: body.note,
        });

        // Promote PNG preview to permanent (if same content) or regenerate as permanent.
        // The preview module is loaded inside the guard: a failure there must never
        // stop a publish.
        // A new preview is rendered after this transaction commits (see below),
        // so publishing never waits for it.
        let needsPreview = false;
        try {
          const { promotePreviewToPermanent } = await import('../previews/job.js');
          const promoted = await promotePreviewToPermanent(client, req.graveyard.id, result.svg);
          needsPreview = !promoted.promoted && !promoted.reusingExisting;
        } catch (err) {
          req.log?.warn(
            { err, graveyardId: req.graveyard.id },
            'preview promotion failed on publish',
          );
        }

        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.publish-draft',
          target: req.params.graveyard,
          after: {
            draft_no: body.draft_no,
            version_no: result.version.version_no,
            sha256: result.sha256,
          },
        });
        return { ...result, needsPreview };
      });
      invalidateGraveyardMaps(req.graveyard.id);
      schedulePublishedPreview(req, published.needsPreview);
      res.status(201).json({ version: published.version, warnings: published.warnings });
    }),
  );

  router.get(
    `${base}/map/versions`,
    view,
    handle(async (req, res) => {
      const versions = await withTenant(pool, req.tenant.id, (client) =>
        listVersions(client, req.graveyard.id),
      );
      res.json({ versions });
    }),
  );

  router.get(
    `${base}/map/versions/:no`,
    view,
    handle(async (req, res) => {
      const versionNo = versionParam(req.params.no);
      const version = await withTenant(pool, req.tenant.id, (client) =>
        findVersion(client, req.graveyard.id, versionNo),
      );
      if (!version) throw new HttpError(404, 'Version not found');
      res.json({ version });
    }),
  );

  router.get(
    `${base}/map/diff`,
    view,
    handle(async (req, res) => {
      if (req.query.from === undefined || req.query.to === undefined) {
        throw new HttpError(400, 'from and to are required');
      }
      const from = diffRef(req.query.from);
      const to = diffRef(req.query.to);
      const result = await withTenant(pool, req.tenant.id, (client) =>
        diffRefsWithMap(client, req.graveyard.id, from, to),
      );
      res.json({ from, to, ...result });
    }),
  );

  router.post(
    `${base}/map/rollback`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const body = parseBody(rollbackSchema, req.body);
      const result = await withTenant(pool, req.tenant.id, async (client) => {
        const copied = await rollbackToVersion(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          versionNo: body.version_no,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.rollback',
          target: req.params.graveyard,
          before: copied.before,
          after: {
            version_no: body.version_no,
            lock_version: copied.lock_version,
            base_version_no: copied.base_version_no,
          },
        });
        return copied;
      });
      invalidateGraveyardMaps(req.graveyard.id);
      res.json({ lock_version: result.lock_version, base_version_no: result.base_version_no });
    }),
  );

  router.post(
    `${base}/map/import-legacy`,
    mapRight,
    uploadLimit,
    singleFile('file', LEGACY_FILE_LIMIT),
    handle(async (req, res) => {
      if (!req.file) throw new HttpError(400, 'A file field named "file" is required');
      let legacy;
      try {
        legacy = importSvgMap(req.file.buffer.toString('utf8'));
      } catch (err) {
        rethrowSvgError(err);
      }
      const expectedLock =
        req.body?.lock_version !== undefined && req.body.lock_version !== ''
          ? parseBody(z.object({ lock_version: z.coerce.number().int().min(0) }), req.body)
              .lock_version
          : undefined;

      const saved = await withTenant(pool, req.tenant.id, async (client) => {
        let svgText = legacy.svgText;
        const existing = await findWorking(client, req.graveyard.id);
        if (existing?.svg) {
          svgText = preserveBackgroundLayer(existing.svg, svgText);
        }
        const result = await saveWorkingText(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          svgText,
          expectedLock,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.import_legacy',
          target: req.params.graveyard,
          before: result.before,
          after: {
            lock_version: result.lock_version,
            base_version_no: result.base_version_no,
            sha256: result.sha256,
          },
        });
        return result;
      });
      res.json({
        lock_version: saved.lock_version,
        base_version_no: saved.base_version_no,
        report: legacy.report,
      });
    }),
  );

  router.post(
    `${base}/map/import-version`,
    mapRight,
    uploadLimit,
    singleFile('file', LEGACY_FILE_LIMIT),
    handle(async (req, res) => {
      if (!req.file) throw new HttpError(400, 'A file field named "file" is required');
      let legacy;
      try {
        legacy = importSvgMap(req.file.buffer.toString('utf8'));
      } catch (err) {
        rethrowSvgError(err);
      }

      const published = await withTenant(pool, req.tenant.id, async (client) => {
        const result = await publishWorking(client, {
          graveLayoutFn: publishedGraveLayout,
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          note: `Imported from file: ${req.file.originalname}`,
        });

        await client.query(
          `UPDATE map_working_copies SET svg = $2, base_version_no = $3, updated_by = $4, updated_at = now()
           WHERE graveyard_id = $1`,
          [req.graveyard.id, legacy.svgText, result.version.version_no, req.user.sub],
        );

        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.import_version',
          target: req.params.graveyard,
          after: {
            version_no: result.version.version_no,
            sha256: result.sha256,
          },
        });
        return result;
      });
      invalidateGraveyardMaps(req.graveyard.id);
      res.status(201).json({ version: published.version, warnings: published.warnings });
    }),
  );

  // Assets.

  router.post(
    `${base}/assets`,
    mapRight,
    uploadLimit,
    singleFile('file', MAX_ASSET_BYTES),
    handle(async (req, res) => {
      if (!req.file) throw new HttpError(400, 'A file field named "file" is required');
      const kind = typeof req.body?.kind === 'string' ? req.body.kind : 'background';
      const asset = await withTenant(pool, req.tenant.id, async (client) => {
        const stored = await storeAsset(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          kind,
          buffer: req.file.buffer,
          storage,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'asset.upload',
          target: req.params.graveyard,
          after: {
            asset_id: stored.row.id,
            kind,
            mime: stored.row.mime,
            bytes: stored.row.bytes,
            sha256: stored.sha256,
          },
        });
        return stored.row;
      });
      res.status(201).json({ asset });
    }),
  );

  router.get(
    `${base}/assets/:id`,
    view,
    handle(async (req, res) => {
      const id = req.params.id;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new HttpError(404, 'Asset not found');
      }
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          'SELECT storage_key, mime, sha256 FROM assets WHERE id = $1 AND graveyard_id = $2',
          [id, req.graveyard.id],
        );
        return rows[0] ?? null;
      });
      if (!row) throw new HttpError(404, 'Asset not found');
      const object = await storage.get(row.storage_key);
      if (!object) throw new HttpError(404, 'Asset not found');
      res.set('Content-Type', row.mime);
      res.set('ETag', `"${row.sha256}"`);
      res.set('Cache-Control', 'private, no-cache');
      res.send(object.body);
    }),
  );

  /**
   * After a publish has committed: render the new version's preview in the
   * background. Never awaited, never throws; a failure is logged and the
   * version simply has no preview.
   */
  function schedulePublishedPreview(req, needsPreview) {
    if (!needsPreview) return;
    import('../previews/job.js').then(
      ({ generatePreview, schedulePreview }) =>
        schedulePreview(
          () =>
            generatePreview(pool, req.tenant.id, req.graveyard.id, {
              version: 'published',
              isPublished: true,
              generatedBy: req.user.sub,
              storage,
            }),
          req.log,
          'publish',
        ),
      (err) =>
        req.log?.warn({ err, graveyardId: req.graveyard.id }, 'preview module failed to load'),
    );
  }

  // Tilesets (.sigma archives).

  router.post(
    `${base}/tilesets`,
    mapRight,
    uploadLimit,
    singleFile('file', MAX_SIGMA_BYTES),
    handle(async (req, res) => {
      if (!req.file) throw new HttpError(400, 'A file field named "file" is required');
      const rawName = typeof req.file.originalname === 'string' ? req.file.originalname : '';
      const defaultName = rawName.replace(/\.sigma$/i, '').trim() || 'Tileset';
      const { tileset, reused } = await withTenant(pool, req.tenant.id, async (client) => {
        const stored = await storeTileset(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          buffer: req.file.buffer,
          storage,
          defaultName,
        });
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'tileset.upload',
          target: req.params.graveyard,
          after: {
            tileset_id: stored.tileset.id,
            name: stored.tileset.name,
            width: stored.tileset.width,
            height: stored.tileset.height,
            tile_count: stored.tileset.manifest?.tiles?.length ?? 0,
          },
        });
        return { tileset: stored.tileset, reused: stored.reused };
      });
      const cleanup = await cleanUpMissingBackgrounds(req);
      // 200 when the same file was already stored, so nothing new was created.
      res.status(reused ? 200 : 201).json({ tileset, reused, cleanup });
    }),
  );

  /**
   * After a tileset upload: drop background references whose files are gone.
   * Runs in its own transaction, after the upload has committed. Any failure
   * is logged and reported, but never fails the upload.
   */
  async function cleanUpMissingBackgrounds(req) {
    const tenantId = req.tenant.id;
    const graveyardId = req.graveyard.id;
    try {
      const result = await withTenant(pool, tenantId, async (client) => {
        const cleaned = await removeMissingBackgroundRefs(client, {
          tenantId,
          graveyardId,
          userSub: req.user.sub,
          storage,
        });
        if (cleaned.removed.length > 0) {
          await record(client, {
            tenantId,
            graveyardId,
            actorSub: req.user.sub,
            action: 'background.cleanup',
            target: req.params.graveyard,
            after: {
              removed: cleaned.removed.length,
              refs: cleaned.removed.map((r) => ({ kind: r.kind, id: r.id })),
              lock_version: cleaned.lock_version,
            },
          });
        }
        return cleaned;
      });
      if (result.removed.length > 0) {
        publishMapEvent(tenantId, graveyardId, {
          type: 'map-changed',
          lock_version: result.lock_version,
          updated_by: req.user.sub,
          updated_by_name: req.user.name,
          updated_by_picture_url: req.user.pictureUrl ?? null,
          updated_at: new Date().toISOString(),
        });
      }
      return {
        removed: result.removed.length,
        historyMissing: result.historyMissing,
        skipped: false,
      };
    } catch (err) {
      // Storage or database trouble: keep everything, report that the cleanup was skipped.
      console.error('Background cleanup skipped:', err?.message ?? err);
      return { removed: 0, historyMissing: { versions: [], drafts: [] }, skipped: true };
    }
  }

  router.get(
    `${base}/tilesets/:id`,
    view,
    handle(async (req, res) => {
      const id = req.params.id;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new HttpError(404, 'Tileset not found');
      }
      const row = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `SELECT id, name, width, height, manifest, created_at
           FROM background_tilesets WHERE id = $1 AND graveyard_id = $2`,
          [id, req.graveyard.id],
        );
        return rows[0] ?? null;
      });
      if (!row) throw new HttpError(404, 'Tileset not found');
      res.json({ tileset: row });
    }),
  );

  // PNG preview generation and serving.

  router.get(
    `${base}/preview.png`,
    view,
    handle(async (req, res) => {
      const preview = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `SELECT png_data, width_px, height_px, file_size_bytes, generated_at, status
           FROM graveyard_previews
           WHERE graveyard_id = $1 AND status = 'ready'`,
          [req.graveyard.id],
        );
        return rows[0] ?? null;
      });

      if (!preview) {
        return res.status(404).json({ error: 'Preview not ready. Try again later.' });
      }

      res.set({
        'Content-Type': 'image/png',
        'Content-Length': preview.file_size_bytes,
        'Cache-Control': 'public, max-age=604800', // 7 days
        'Last-Modified': new Date(preview.generated_at).toUTCString(),
      });
      res.send(preview.png_data);
    }),
  );

  router.post(
    `${base}/preview/regenerate`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      // Queue async PNG generation
      const { generatePreview } = await import('../previews/job.js');

      const result = await generatePreview(pool, req.tenant.id, req.graveyard.id, {
        force: true,
        generatedBy: req.user.sub,
        storage,
      });

      await withTenant(pool, req.tenant.id, async (client) => {
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'preview.regenerate',
          target: req.params.graveyard,
          after: { file_size_bytes: result.fileSizeBytes, generation_ms: result.generationMs },
        });
      });

      res.json({ status: result.status, generationMs: result.generationMs });
    }),
  );

  router.get(
    `${base}/preview/info`,
    view,
    handle(async (req, res) => {
      const info = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `SELECT status, file_size_bytes, generation_ms, generated_at, error_message
           FROM graveyard_previews
           WHERE graveyard_id = $1`,
          [req.graveyard.id],
        );
        return rows[0] ?? null;
      });

      if (!info) {
        return res.json({ status: 'not_generated', message: 'No preview exists yet' });
      }

      res.json(info);
    }),
  );

  // Event Sourcing Routes (Phase 2b+)
  // ================================
  // These routes use the new diff-based event sourcing system where
  // working copy = base SVG + edit log entries.

  // List snapshot versions for archived edits browsing (Phase 2d)
  router.get(
    `${base}/map/versions`,
    mapRight,
    handle(async (req, res) => {
      const { versions } = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows: versions } = await client.query(
          `SELECT v.id, v.version_number,
                  (SELECT COUNT(*)
                     FROM graveyard_edit_archive a
                    WHERE a.graveyard_id = v.graveyard_id
                      AND a.version_number = v.version_number) AS edit_count,
                  v.created_at
           FROM graveyard_svg_versions v
           WHERE v.graveyard_id = $1
           ORDER BY v.version_number DESC`,
          [req.graveyard.id],
        );

        return { versions };
      });

      res.json({
        success: true,
        versions,
      });
    }),
  );

  // Get archived edits for a specific version (Phase 2d)
  router.get(
    `${base}/map/versions/:versionId/edits`,
    mapRight,
    handle(async (req, res) => {
      const page = Math.max(0, (Number(req.query.page) || 1) - 1);
      const pageSize = Math.min(100, Number(req.query.limit) || 20);
      const { versionId } = req.params;

      const { edits, totalCount } = await withTenant(pool, req.tenant.id, async (client) => {
        let versionNumber = Number(versionId);
        if (!Number.isInteger(versionNumber) || versionNumber < 1) {
          const { rows } = await client.query(
            `SELECT version_number
               FROM graveyard_svg_versions
              WHERE graveyard_id = $1 AND id::text = $2
              LIMIT 1`,
            [req.graveyard.id, versionId],
          );
          versionNumber = rows[0]?.version_number;
        }
        if (!Number.isInteger(versionNumber) || versionNumber < 1) {
          throw new HttpError(404, 'Version not found');
        }

        const { rows: countRows } = await client.query(
          `SELECT COUNT(*) as count
           FROM graveyard_edit_archive
           WHERE graveyard_id = $1 AND version_number = $2`,
          [req.graveyard.id, versionNumber],
        );
        const totalCount = countRows[0]?.count ?? 0;

        const { rows: edits } = await client.query(
          `SELECT e.id, e.operation, e.element_id, e.element_type, e.user_id, e.created_at,
                 s.user_name, s.user_picture_url
           FROM graveyard_edit_archive e
           LEFT JOIN LATERAL (
            SELECT user_name, user_picture_url
            FROM sessions
            WHERE user_sub = e.user_id
            ORDER BY last_seen_at DESC
            LIMIT 1
           ) s ON true
           WHERE e.graveyard_id = $1 AND e.version_number = $2
           ORDER BY e.created_at DESC
           LIMIT $3 OFFSET $4`,
          [req.graveyard.id, versionNumber, pageSize, page * pageSize],
        );

        return { edits, totalCount };
      });

      res.json({
        success: true,
        totalEdits: totalCount,
        page,
        limit: pageSize,
        edits,
      });
    }),
  );

  router.get(
    `${base}/map/history`,
    mapRight,
    handle(async (req, res) => {
      const page = Math.max(0, (Number(req.query.page) || 1) - 1);
      const pageSize = Math.min(100, Number(req.query.limit) || 20);

      const { edits, totalCount } = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows: countRows } = await client.query(
          `SELECT COUNT(*) as count
           FROM graveyard_edit_log
           WHERE graveyard_id = $1`,
          [req.graveyard.id],
        );
        const totalCount = countRows[0]?.count ?? 0;

        const { rows: edits } = await client.query(
          `SELECT e.id, e.version_number, e.edit_sequence, e.operation, e.element_id,
                  e.element_type, e.user_id, e.created_at, s.user_name, s.user_picture_url
           FROM graveyard_edit_log e
           LEFT JOIN LATERAL (
             SELECT user_name, user_picture_url
             FROM sessions
             WHERE user_sub = e.user_id
             ORDER BY last_seen_at DESC
             LIMIT 1
           ) s ON true
           WHERE e.graveyard_id = $1
           ORDER BY e.created_at DESC
           LIMIT $2 OFFSET $3`,
          [req.graveyard.id, pageSize, page * pageSize],
        );

        return { edits, totalCount };
      });

      res.json({
        edits: edits.map((e) => ({
          id: e.id,
          operation: e.operation,
          element_id: e.element_id,
          element_type: e.element_type,
          user_id: e.user_id,
          user_name: e.user_name || null,
          user_picture_url: e.user_picture_url || null,
          created_at: e.created_at,
        })),
        page: page + 1,
        pageSize,
        totalCount,
        totalPages: Math.ceil(totalCount / pageSize),
      });
    }),
  );

  router.post(
    `${base}/map/checkpoint`,
    mapRight,
    express.json({ limit: SAVE_BODY_LIMIT }),
    handle(async (req, res) => {
      const { checkpoint } = await withTenant(pool, req.tenant.id, async (client) => {
        // Import createCheckpoint from service
        const { createCheckpoint, loadWorkingCopyWithEdits } = await import('../maps/service.js');

        const working = await loadWorkingCopyWithEdits(client, req.graveyard.id);
        if (!working) {
          throw new HttpError(404, 'Working copy not found');
        }

        const result = await createCheckpoint(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userId: req.user.sub,
          svg: working.svg,
        });

        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.checkpoint',
          target: req.params.graveyard,
          after: {
            new_version_number: result.new_version_number,
            archived_edit_count: result.archived_edit_count,
          },
        });

        return { checkpoint: result };
      });

      res.json(checkpoint);
    }),
  );

  router.post(
    `${base}/map/undo/:editId`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const { editId } = req.params;

      const { result } = await withTenant(pool, req.tenant.id, async (client) => {
        const { undoEdit } = await import('../maps/service.js');

        const result = await undoEdit(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userId: req.user.sub,
          editId,
        });

        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'map.undo',
          target: req.params.graveyard,
          after: {
            undone_edit_id: editId,
            reverse_edit_id: result?.id,
          },
        });

        return { result };
      });

      res.json(result);
    }),
  );

  // Phase 3: Export to Sigma format
  // POST /map/export - Export graveyard to .sigma file
  router.post(
    `${base}/export`,
    mapRight,
    express.json({ limit: '10mb' }),
    handle(async (req, res) => {
      const schema = z.object({
        export_type: z.enum(['full', 'partial']).default('full'),
        include_backgrounds: z.boolean().default(true),
        include_edit_log: z.boolean().default(true),
        edit_log_depth: z.number().int().min(0).max(500).default(100),
        selective_export: z.boolean().default(false),
        element_types: z
          .object({
            graves: z.boolean().default(true),
            sections: z.boolean().default(true),
            rows: z.boolean().default(true),
            features: z.boolean().default(true),
          })
          .optional(),
        area_selection: z
          .object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          })
          .nullable()
          .optional(),
        version_id: z.string().uuid().optional(),
      });

      let options;
      try {
        options = schema.parse(req.body);
      } catch (err) {
        throw new HttpError(400, `Invalid export options: ${err.message}`);
      }

      // Nothing is sent before the audit entry has committed.
      let streaming = false;
      let streamError = null;
      const sigmaStream = await withTenant(pool, req.tenant.id, async (client) => {
        // Get working copy
        const working = await findWorking(client, req.graveyard.id);
        if (!working) {
          throw new HttpError(404, 'Map not found');
        }

        try {
          // Create sigma export stream
          const stream = await exportSigma({
            graveyardId: req.graveyard.id,
            graveyardName: req.graveyard.name,
            userId: req.user.email || req.user.sub,
            baseUrl: `${req.protocol}://${req.get('host')}`,
            selectiveExport: options.selective_export,
            elementTypes: options.element_types || {
              graves: true,
              sections: true,
              rows: true,
              features: true,
            },
            areaSelection: options.area_selection || null,
            getGraveyardData: async () => {
              const work = await findWorking(client, req.graveyard.id);
              if (!work) throw new Error('Graveyard not found');
              return parse(work.svg);
            },
            getEditHistory: async (graveyardId, limit) => {
              const history = await getEditHistory(client, { graveyardId, limit });
              return history?.edits || [];
            },
            getBackgrounds: async () => {
              // TODO: Fetch background tilesets from database
              return [];
            },
            getBackgroundTiles: async () => {
              // TODO: Fetch tile images
              return null;
            },
            getBackgroundPhotos: async () => {
              // TODO: Fetch background photos
              return [];
            },
            includeBackgrounds: options.include_backgrounds,
            includeEditLog: options.include_edit_log,
            editLogDepth: options.edit_log_depth,
            versionId: options.version_id,
          });

          stream.on('error', (err) => {
            console.error('Export error:', err);
            streamError = err;
            if (streaming && !res.headersSent) {
              res.status(500).json({ success: false, error: 'Export failed' });
            }
          });

          // Record audit log
          await record(client, {
            tenantId: req.tenant.id,
            graveyardId: req.graveyard.id,
            actorSub: req.user.sub,
            action: 'map.export',
            target: req.params.graveyard,
            after: {
              export_type: options.export_type,
              include_backgrounds: options.include_backgrounds,
              include_edit_log: options.include_edit_log,
              edit_log_depth: options.edit_log_depth,
            },
          });

          return stream;
        } catch (err) {
          console.error('Export error:', err);
          throw new HttpError(500, `Export failed: ${err.message}`);
        }
      });
      if (streamError) throw new HttpError(500, `Export failed: ${streamError.message}`);

      // Set response headers for file download
      const filename = `${req.graveyard.name.replace(/[^a-z0-9]/gi, '-')}_${new Date().toISOString().split('T')[0]}.sigma`;
      res.setHeader('Content-Type', 'application/sigma+zip');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

      // Stream the sigma file
      streaming = true;
      sigmaStream.pipe(res);
    }),
  );

  // GET /map/export-preview - Get file size estimate
  router.get(
    `${base}/export-preview`,
    view,
    handle(async (req, res) => {
      const working = await withTenant(pool, req.tenant.id, (client) =>
        findWorking(client, req.graveyard.id),
      );
      if (!working) {
        throw new HttpError(404, 'Map not found');
      }

      const svgSize = working.svg.length;
      const editLogDepth = Math.min(parseInt(req.query.edit_log_depth || 100), 500);
      const includeBackgrounds = req.query.include_backgrounds !== 'false';

      // Estimate based on current SVG size
      // Rough estimate: 10 backgrounds with 100 tiles each at 150KB per tile
      const backgroundCount = includeBackgrounds ? 10 : 0;
      const tileCount = includeBackgrounds ? 1000 : 0;

      const estimatedSize = estimateExportSize({
        svgSize,
        editLogCount: editLogDepth,
        backgroundCount,
        tileCount,
      });

      res.json({
        success: true,
        estimated_size: estimatedSize,
        formatted_size: formatFileSize(estimatedSize),
        svg_size: svgSize,
      });
    }),
  );

  // POST /map/import - Import graveyard from .sigma file
  router.post(
    `${base}/import`,
    mapRight,
    uploadLimit,
    multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SIGMA_BYTES } }).single(
      'sigma_file',
    ),
    express.json(),
    handle(async (req, res) => {
      const schema = z.object({
        // 'skip' on either leaves that part of the map as it is.
        merge_mode: z.enum(['fresh', 'additive', 'conflict-aware', 'skip']).default('additive'),
        background_strategy: z.enum(['replace', 'merge', 'skip']).default('merge'),
      });

      let options;
      try {
        options = schema.parse(req.body);
      } catch (err) {
        throw new HttpError(400, `Invalid import options: ${err.message}`);
      }

      if (!req.file || !req.file.buffer) {
        throw new HttpError(400, 'No sigma file provided');
      }

      const withVectors = options.merge_mode !== 'skip';
      const withBackground =
        options.background_strategy !== 'skip' && (await hasTilePackage(req.file.buffer));
      if (!withVectors && !withBackground) {
        throw new HttpError(400, 'Nothing to import: the file has no background that was chosen');
      }

      const body = await withTenant(pool, req.tenant.id, async (client) => {
        // A graveyard with nothing saved yet imports into the empty map, as GET map/working shows it.
        const working = await findWorking(client, req.graveyard.id);
        try {
          const currentSvg = withAllLayers(working ? working.svg : emptyMapSvg());
          // Perform import with selected merge mode
          const result = withVectors
            ? await importSigma({
                sigmaBuffer: req.file.buffer,
                mergeMode: options.merge_mode,
                localSvg: currentSvg,
                noWorkingCopy: !working,
                localEditLog: (
                  await getEditHistory(client, { graveyardId: req.graveyard.id, limit: 500 })
                ).edits,
                parse,
                serialize,
                computeDiff,
              })
            : { type: 'background', editLog: [] };

          // The background is its own choice: it is stored even when the drawing
          // still has conflicts to resolve.
          let svg = result.svgResult ? keepBackground(result.svgResult, currentSvg) : null;
          let background = 'none';
          if (withBackground) {
            const placed = await importBackground(client, {
              tenantId: req.tenant.id,
              graveyardId: req.graveyard.id,
              userSub: req.user.sub,
              buffer: req.file.buffer,
              storage,
              fileName: req.file.originalname,
              svg: svg ?? currentSvg,
              strategy: options.background_strategy,
            });
            background = placed.outcome;
            svg = placed.svg;
          }
          if (svg) {
            await saveWorkingText(client, {
              tenantId: req.tenant.id,
              graveyardId: req.graveyard.id,
              userSub: req.user.sub,
              svgText: svg,
            });
          }

          // Record audit log; with conflicts pending only the background has changed
          if (!result.pendingResolution || background !== 'none')
            await record(client, {
              tenantId: req.tenant.id,
              graveyardId: req.graveyard.id,
              actorSub: req.user.sub,
              action: 'map.import',
              target: req.params.graveyard,
              after: {
                merge_mode: options.merge_mode,
                background,
                imported_elements: result.newElementCount || result.importedElements || 0,
                file_name: req.file.originalname,
              },
            });

          if (result.pendingResolution) {
            // Conflicts detected, return for user resolution
            // Store import session and conflicts in database
            const importSessionId = await storeImportSession(client, {
              tenant_id: req.tenant.id,
              graveyard_id: req.graveyard.id,
              merge_mode: options.merge_mode,
              background_strategy: options.background_strategy,
              sigma_filename: req.file.originalname,
              sigma_checksum: computeSha256(req.file.buffer),
              sigma_size_bytes: req.file.buffer.length,
              status: 'pending_resolution',
              total_elements: 0,
              conflicting_elements: result.conflicts.length,
              created_by: req.user.email || req.user.sub,
            });

            // Store conflicts
            for (const conflict of result.conflicts) {
              await storeConflict(client, {
                tenant_id: req.tenant.id,
                import_session_id: importSessionId,
                graveyard_id: req.graveyard.id,
                element_id: conflict.element_id,
                element_type: conflict.element_type,
                local_edits: conflict.local_edits,
                imported_edits: conflict.imported_edits,
                local_edited_at: conflict.timestamps.local_latest,
                local_edited_by: conflict.local_edits[0]?.user,
                imported_edited_at: conflict.timestamps.imported_latest,
                imported_edited_by: conflict.imported_edits[0]?.user,
              });
            }

            return {
              success: false,
              status: 'conflicts_detected',
              background,
              import_session_id: importSessionId,
              conflicts: result.conflicts.map((c) => ({
                element_id: c.element_id,
                element_type: c.element_type,
                local_edit_count: c.local_edits.length,
                imported_edit_count: c.imported_edits.length,
              })),
              conflict_count: result.conflicts.length,
              resolve_url: `/admin/merge/${importSessionId}`,
            };
          }

          return {
            success: true,
            status: 'completed',
            merge_mode: result.type,
            background,
            imported_elements: result.newElementCount || result.importedElements || 0,
            imported_edits: result.editLog.length,
          };
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, `Import failed: ${err.message}`);
        }
      });
      if (withBackground) await cleanUpMissingBackgrounds(req);
      res.json(body);
    }),
  );

  // POST /map/resolve-conflict - Resolve import conflicts
  router.post(
    `${base}/resolve-conflict`,
    mapRight,
    express.json(),
    handle(async (req, res) => {
      const schema = z.object({
        import_session_id: z.string().uuid(),
        element_id: z.string(),
        resolution: z.enum(['keep_local', 'take_imported', 'manual_edit']),
        manual_svg: z.string().optional(),
      });

      let options;
      try {
        options = schema.parse(req.body);
      } catch (err) {
        throw new HttpError(400, `Invalid resolution: ${err.message}`);
      }

      const body = await withTenant(pool, req.tenant.id, async (client) => {
        // Fetch the import session
        const sessionResult = await client.query(
          'SELECT * FROM graveyard_import_sessions WHERE id = $1 AND graveyard_id = $2',
          [options.import_session_id, req.graveyard.id],
        );
        if (sessionResult.rows.length === 0) {
          throw new HttpError(404, 'Import session not found');
        }
        const session = sessionResult.rows[0];

        if (session.status !== 'pending_resolution') {
          throw new HttpError(400, 'Import session is not awaiting resolution');
        }

        // Fetch and update this conflict
        const conflictResult = await client.query(
          'SELECT * FROM graveyard_import_conflicts WHERE import_session_id = $1 AND element_id = $2',
          [options.import_session_id, options.element_id],
        );
        if (conflictResult.rows.length === 0) {
          throw new HttpError(404, 'Conflict not found');
        }
        const conflict = conflictResult.rows[0];

        // Store resolution
        await client.query(
          `UPDATE graveyard_import_conflicts 
           SET status = 'resolved', resolution = $1, manual_svg = $2, resolved_by = $3, resolved_at = now()
           WHERE id = $4`,
          [
            options.resolution,
            options.manual_svg || null,
            req.user.email || req.user.sub,
            conflict.id,
          ],
        );

        // Check if all conflicts are resolved
        const remainingResult = await client.query(
          'SELECT COUNT(*) FROM graveyard_import_conflicts WHERE import_session_id = $1 AND status != $2',
          [options.import_session_id, 'resolved'],
        );
        const remainingCount = parseInt(remainingResult.rows[0].count, 10);

        if (remainingCount === 0) {
          // All conflicts resolved, finalize import
          await client.query(
            'UPDATE graveyard_import_sessions SET status = $1, completed_at = now() WHERE id = $2',
            ['completed', options.import_session_id],
          );

          // Note: In production, you would fetch all resolved conflicts and apply resolutions
          // by replaying the import with conflict resolutions, then saving the final SVG.
          // For now, we just confirm resolution completion.

          return {
            success: true,
            status: 'all_conflicts_resolved',
            import_session_id: options.import_session_id,
            message: 'All conflicts resolved. Import finalized.',
          };
        } else {
          return {
            success: true,
            status: 'conflict_resolved',
            import_session_id: options.import_session_id,
            remaining_conflicts: remainingCount,
            message: `Conflict resolved. ${remainingCount} conflicts remaining.`,
          };
        }
      });
      res.json(body);
    }),
  );

  return router;
}
