import express, { Router } from 'express';
import { z } from 'zod';
import { record } from '../audit/audit.js';
import { requireRight } from '../auth/middleware.js';
import { withTenant } from '../db/withTenant.js';
import { HttpError } from '../middleware/errors.js';
import { FEATURE_KINDS } from '../../shared/svg/index.js';
import {
  addPhoto,
  createFeature,
  deleteFeature,
  deletePhoto,
  listFeatures,
  updateFeature,
  updatePhoto,
} from '../features/service.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must be an http or https address');
const dateOrNull = z.string().regex(DATE, 'must be a date as YYYY-MM-DD').nullable();

const featureFields = {
  name: z.string().trim().min(1, 'is required').max(200, 'must be at most 200 characters'),
  description: z.string().trim().max(4000, 'must be at most 4000 characters'),
  url: httpUrl.nullable(),
  temporary: z.boolean(),
  valid_from: dateOrNull,
  valid_to: dateOrNull,
};
const createSchema = z.object({
  kind: z.enum(FEATURE_KINDS),
  name: featureFields.name,
  description: featureFields.description.default(''),
  url: featureFields.url.default(null),
  temporary: featureFields.temporary.default(false),
  valid_from: featureFields.valid_from.default(null),
  valid_to: featureFields.valid_to.default(null),
});
const patchSchema = z
  .object({
    name: featureFields.name.optional(),
    description: featureFields.description.optional(),
    url: featureFields.url.optional(),
    temporary: featureFields.temporary.optional(),
    valid_from: featureFields.valid_from.optional(),
    valid_to: featureFields.valid_to.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'nothing to change' });
const photoCreateSchema = z.object({
  asset_id: z.string().uuid('must be a uuid'),
  caption: z.string().trim().max(500, 'must be at most 500 characters').default(''),
});
const photoPatchSchema = z
  .object({
    caption: z.string().trim().max(500, 'must be at most 500 characters').optional(),
    sort: z.number().int().min(-10000).max(10000).optional(),
  })
  .refine((body) => body.caption !== undefined || body.sort !== undefined, {
    message: 'nothing to change',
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

/** @param {unknown} value @returns {string} a uuid path parameter, or 404 */
function uuidParam(value) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new HttpError(404, 'Not found');
  }
  return value;
}

/**
 * Feature routes inside the admin router. Reads need `view`, writes need `map`.
 * Every write is audited in the same transaction.
 *
 * @param {{ pool: import('pg').Pool }} deps
 * @returns {import('express').Router}
 */
export function createFeatureRouter({ pool }) {
  const router = Router();
  const base = '/t/:tenant/g/:graveyard/features';
  const view = requireRight(pool, 'view', { graveyardParam: 'graveyard' });
  const mapRight = requireRight(pool, 'map', { graveyardParam: 'graveyard' });

  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };
  const audit = (client, req, action, target, before, after) =>
    record(client, {
      tenantId: req.tenant.id,
      graveyardId: req.graveyard.id,
      actorSub: req.user.sub,
      action,
      target,
      before,
      after,
    });

  router.get(
    base,
    view,
    handle(async (req, res) => {
      const features = await withTenant(pool, req.tenant.id, (client) =>
        listFeatures(client, req.graveyard.id),
      );
      res.json({ features });
    }),
  );

  router.post(
    base,
    mapRight,
    express.json({ limit: '64kb' }),
    handle(async (req, res) => {
      const input = parseBody(createSchema, req.body);
      const feature = await withTenant(pool, req.tenant.id, async (client) => {
        const created = await createFeature(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          userSub: req.user.sub,
          input,
        });
        await audit(client, req, 'feature.create', `feature:${created.id}`, null, created);
        return created;
      });
      res.status(201).json({ feature });
    }),
  );

  router.patch(
    `${base}/:id`,
    mapRight,
    express.json({ limit: '64kb' }),
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      const patch = parseBody(patchSchema, req.body);
      const feature = await withTenant(pool, req.tenant.id, async (client) => {
        const before = (await listFeatures(client, req.graveyard.id)).find((f) => f.id === id);
        const updated = await updateFeature(client, {
          graveyardId: req.graveyard.id,
          featureId: id,
          userSub: req.user.sub,
          patch,
        });
        await audit(client, req, 'feature.update', `feature:${id}`, before ?? null, updated);
        return updated;
      });
      res.json({ feature });
    }),
  );

  router.delete(
    `${base}/:id`,
    mapRight,
    handle(async (req, res) => {
      const id = uuidParam(req.params.id);
      await withTenant(pool, req.tenant.id, async (client) => {
        await deleteFeature(client, id, req.graveyard.id);
        await audit(client, req, 'feature.delete', `feature:${id}`, null, null);
      });
      res.status(204).end();
    }),
  );

  router.post(
    `${base}/:id/photos`,
    mapRight,
    express.json({ limit: '16kb' }),
    handle(async (req, res) => {
      const featureId = uuidParam(req.params.id);
      const body = parseBody(photoCreateSchema, req.body);
      const photo = await withTenant(pool, req.tenant.id, async (client) => {
        const created = await addPhoto(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          featureId,
          assetId: body.asset_id,
          caption: body.caption,
        });
        await audit(client, req, 'feature.photo_add', `feature:${featureId}`, null, created);
        return created;
      });
      res.status(201).json({ photo });
    }),
  );

  router.patch(
    `${base}/:id/photos/:photoId`,
    mapRight,
    express.json({ limit: '16kb' }),
    handle(async (req, res) => {
      const featureId = uuidParam(req.params.id);
      const photoId = uuidParam(req.params.photoId);
      const patch = parseBody(photoPatchSchema, req.body);
      const photo = await withTenant(pool, req.tenant.id, async (client) => {
        const updated = await updatePhoto(client, {
          graveyardId: req.graveyard.id,
          featureId,
          photoId,
          patch,
        });
        await audit(client, req, 'feature.photo_update', `feature:${featureId}`, null, updated);
        return updated;
      });
      res.json({ photo });
    }),
  );

  router.delete(
    `${base}/:id/photos/:photoId`,
    mapRight,
    handle(async (req, res) => {
      const featureId = uuidParam(req.params.id);
      const photoId = uuidParam(req.params.photoId);
      await withTenant(pool, req.tenant.id, async (client) => {
        await deletePhoto(client, { graveyardId: req.graveyard.id, featureId, photoId });
        await audit(client, req, 'feature.photo_delete', `feature:${featureId}`, null, null);
      });
      res.status(204).end();
    }),
  );

  return router;
}
