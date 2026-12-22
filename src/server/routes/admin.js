import { Router } from 'express';
import { z } from 'zod';
import { record } from '../audit/audit.js';
import { revokeGrant } from '../oauth/store.js';
import { findTenantBySlug, withPlatformAdmin, withUserSub } from '../auth/db.js';
import {
  requireAuth,
  requirePlatformAdmin,
  requireRight,
  requireSameOrigin,
} from '../auth/middleware.js';
import { effectiveRights, RIGHTS } from '../auth/rights.js';
import { hashGatePassword } from '../auth/gate.js';
import { withTenant } from '../db/withTenant.js';
import { createStorage } from '../storage/index.js';
import { HttpError } from '../middleware/errors.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import { createMapRouter } from './maps.js';
import { aiMappingInfo, createAiMappingRouter } from './aiMapping.js';
import { createGraveRouter } from './graves.js';
import { createFeatureRouter } from './features.js';
import { createRequestRouter } from './requests.js';
import { resolveNotice } from '../tdm/notice.js';
import {
  pickSettings,
  readSettings,
  SETTING_FIELDS,
  tdmSettingsPatchSchema,
} from '../tdm/settings.js';

const slugSchema = z
  .string()
  .regex(SLUG_PATTERN, 'must be 1-63 lowercase letters, digits or hyphens');
const nameSchema = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(200, 'must be at most 200 characters');
const sortSchema = z.number().int().min(-10000).max(10000);

const tenantCreateSchema = z.object({ slug: slugSchema, name: nameSchema });
const tenantPatchSchema = z.object({ name: nameSchema });
const tenantGateSchema = z
  .object({
    password: z
      .preprocess(
        (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
        z.string().max(200, 'must be at most 200 characters').nullable(),
      )
      .optional(),
    allowEmbed: z.boolean().optional(),
  })
  .refine((body) => body.password !== undefined || body.allowEmbed !== undefined, {
    message: 'nothing to change',
  });
const graveyardCreateSchema = z.object({
  slug: slugSchema,
  name: nameSchema,
  sort: sortSchema.default(0),
});
const graveyardPatchSchema = z
  .object({ name: nameSchema.optional(), sort: sortSchema.optional() })
  .refine((body) => body.name !== undefined || body.sort !== undefined, {
    message: 'nothing to change',
  });
const grantPutSchema = z.object({ rights: z.array(z.enum(RIGHTS)).min(1, 'at least one right') });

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

/**
 * Like requireRight, but a platform admin passes for any tenant. For the TDM
 * settings (P12), which the brief opens to the tenant admin and the platform admin.
 * @param {import('pg').Pool} pool
 * @param {string} right
 */
function requireRightOrPlatform(pool, right) {
  const byRight = requireRight(pool, right);
  return async function rightOrPlatformGuard(req, res, next) {
    if (!req.user?.platformAdmin) return byRight(req, res, next);
    try {
      const found = await findTenantBySlug(pool, slugParam(req.params.tenant));
      if (!found) throw new HttpError(404, 'Tenant not found');
      req.tenant = { id: found.id, slug: found.slug, name: found.name };
      req.rights = [right];
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Maps a unique-constraint violation to 409, passing other errors through. */
function mapUnique(message) {
  return (err) => {
    if (err && err.code === '23505') throw new HttpError(409, message);
    throw err;
  };
}

/** @param {string | undefined} value @returns {string} the value, or 404 when not a valid slug */
function slugParam(value) {
  if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) {
    throw new HttpError(404, 'Not found');
  }
  return value;
}

/** @param {string | undefined} value */
function subParam(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 255) {
    throw new HttpError(400, 'user sub must be 1-255 characters');
  }
  return value;
}

/**
 * Tenants the user can see: those with group rights, and those where a grant
 * exists. Each carries its graveyards the user has rights on.
 *
 * @param {import('pg').Pool} pool
 * @param {import('../auth/session.js').SessionUser} user
 */
async function loadVisibleTenants(pool, user) {
  const grants = (
    await withUserSub(pool, user.sub, (client) =>
      client.query('SELECT tenant_id, graveyard_id, rights FROM graveyard_grants'),
    )
  ).rows;
  const grantsByGraveyard = new Map(grants.map((grant) => [grant.graveyard_id, grant.rights]));

  /** @type {Map<string, { id: string, slug: string, name: string }>} */
  const tenants = new Map();
  const tenantSlugs = new Set([
    ...Object.keys(user.groupRights ?? {}),
    ...Object.keys(user.graveyardGroupRights ?? {}),
  ]);
  for (const slug of tenantSlugs) {
    const tenant = await findTenantBySlug(pool, slug);
    if (tenant) tenants.set(tenant.slug, tenant);
  }
  for (const tenantId of new Set(grants.map((grant) => grant.tenant_id))) {
    const { rows } = await withTenant(pool, tenantId, (client) =>
      client.query('SELECT id, slug, name FROM tenants WHERE id = $1', [tenantId]),
    );
    if (rows[0] && !tenants.has(rows[0].slug)) tenants.set(rows[0].slug, rows[0]);
  }

  const views = [];
  for (const tenant of tenants.values()) {
    const groupRights =
      user.groupRights && Object.hasOwn(user.groupRights, tenant.slug)
        ? user.groupRights[tenant.slug]
        : [];
    const tenantGraveyardGroups =
      user.graveyardGroupRights && Object.hasOwn(user.graveyardGroupRights, tenant.slug)
        ? user.graveyardGroupRights[tenant.slug]
        : {};
    const { rows: graveyards } = await withTenant(pool, tenant.id, (client) =>
      client.query('SELECT id, slug, name, sort FROM graveyards ORDER BY sort, slug'),
    );
    const visible = graveyards
      .map((graveyard) => ({
        slug: graveyard.slug,
        name: graveyard.name,
        sort: graveyard.sort,
        rights: effectiveRights({
          groupRights,
          graveyardGroupRights: Object.hasOwn(tenantGraveyardGroups, graveyard.slug)
            ? tenantGraveyardGroups[graveyard.slug]
            : [],
          grantRights: grantsByGraveyard.get(graveyard.id) ?? [],
        }),
      }))
      .filter((graveyard) => graveyard.rights.length > 0);
    if (groupRights.length === 0 && visible.length === 0) continue;
    views.push({ slug: tenant.slug, name: tenant.name, rights: groupRights, graveyards: visible });
  }
  return views.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * @param {import('pg').PoolClient} client
 * @param {string} slug
 */
async function findGraveyard(client, slug) {
  const { rows } = await client.query(
    'SELECT id, slug, name, sort FROM graveyards WHERE slug = $1',
    [slug],
  );
  if (!rows[0]) throw new HttpError(404, 'Graveyard not found');
  return rows[0];
}

/**
 * Admin API, mounted at /api/admin. Every route needs a signed-in user. Every
 * mutation runs in one transaction with exactly one audit event.
 *
 * @param {{
 *   config: ReturnType<typeof import('../config.js').loadConfig>,
 *   pool: import('pg').Pool,
 *   storage?: ReturnType<typeof createStorage>,
 * }} deps
 * @returns {import('express').Router}
 */
export function createAdminRouter({
  config,
  pool,
  storage = createStorage(config.storage),
  aiReader,
  logger,
}) {
  const router = Router();
  router.use(requireSameOrigin(config.baseUrl));
  router.use(requireAuth);

  router.get('/me', async (req, res, next) => {
    try {
      const tenants = await loadVisibleTenants(pool, req.user);
      res.json({
        user: {
          sub: req.user.sub,
          name: req.user.name,
          pictureUrl: req.user.pictureUrl,
          authMethod: req.user.authMethod,
        },
        platformAdmin: req.user.platformAdmin,
        oidcPrefix: config.auth.oidc.groupPrefix,
        tenants,
      });
    } catch (err) {
      next(err);
    }
  });

  // Platform admin: tenants.

  router.get('/tenants', requirePlatformAdmin, async (_req, res, next) => {
    try {
      const { rows } = await withPlatformAdmin(pool, (client) =>
        client.query('SELECT id, slug, name, created_at FROM tenants ORDER BY slug'),
      );
      res.json({ tenants: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tenants', requirePlatformAdmin, async (req, res, next) => {
    try {
      const body = parseBody(tenantCreateSchema, req.body);
      const tenant = await withPlatformAdmin(pool, async (client) => {
        const { rows } = await client.query(
          'INSERT INTO tenants (slug, name) VALUES ($1, $2) RETURNING id, slug, name, created_at',
          [body.slug, body.name],
        );
        const created = rows[0];
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [created.id]);
        await record(client, {
          tenantId: created.id,
          actorSub: req.user.sub,
          action: 'tenant.create',
          target: created.slug,
          after: { slug: created.slug, name: created.name },
        });
        return created;
      }).catch(mapUnique('A tenant with this slug already exists'));
      res.status(201).json({ tenant });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/tenants/:tenant', requirePlatformAdmin, async (req, res, next) => {
    try {
      const slug = slugParam(req.params.tenant);
      const body = parseBody(tenantPatchSchema, req.body);
      const tenant = await withPlatformAdmin(pool, async (client) => {
        const lookup = await client.query('SELECT id, slug, name FROM tenants WHERE slug = $1', [
          slug,
        ]);
        const found = lookup.rows[0];
        if (!found) throw new HttpError(404, 'Tenant not found');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [found.id]);
        const { rows } = await client.query(
          'UPDATE tenants SET name = $1 WHERE id = $2 RETURNING id, slug, name, created_at',
          [body.name, found.id],
        );
        await record(client, {
          tenantId: found.id,
          actorSub: req.user.sub,
          action: 'tenant.update',
          target: slug,
          before: { name: found.name },
          after: { name: rows[0].name },
        });
        return rows[0];
      });
      res.json({ tenant });
    } catch (err) {
      next(err);
    }
  });

  // Tenant admin: TDM notice settings (P12). Texts and contact are tenant
  // configuration; a platform admin passes requireRight too.

  router.get(
    '/t/:tenant/tdm-notice',
    requireRightOrPlatform(pool, 'view'),
    async (req, res, next) => {
      try {
        const settings = await readSettings(pool, req.tenant.id);
        res.json({
          notice: resolveNotice({
            baseUrl: config.baseUrl,
            tenant: req.tenant.slug,
            rights: settings,
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/t/:tenant/settings',
    requireRightOrPlatform(pool, 'admin'),
    async (req, res, next) => {
      try {
        const settings = await readSettings(pool, req.tenant.id);
        res.json({
          settings,
          ai_mapping: aiMappingInfo({ config, reader: aiReader }),
          notice: resolveNotice({
            baseUrl: config.baseUrl,
            tenant: req.tenant.slug,
            rights: settings,
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Platform admin: every MCP grant, and revocation of one. A revoked grant
  // stops all its tokens at once. The grant id is the only identifier logged.
  router.get('/mcp/grants', requirePlatformAdmin, async (_req, res, next) => {
    try {
      const { rows } = await withPlatformAdmin(pool, (client) =>
        client.query(
          `SELECT g.id AS grant_id, c.client_name, g.accepted_at, g.last_used_at, g.revoked_at,
                  COALESCE((SELECT sum(u.calls)::int FROM mcp_usage u
                             WHERE u.grant_id = g.id AND u.day >= current_date - 30), 0) AS calls_30d,
                  (SELECT count(DISTINCT u.tenant_id)::int FROM mcp_usage u
                    WHERE u.grant_id = g.id AND u.day >= current_date - 30) AS tenants_30d
             FROM mcp_grants g
             JOIN mcp_clients c ON c.client_id = g.client_id
            ORDER BY g.accepted_at DESC
            LIMIT 500`,
        ),
      );
      res.set('Cache-Control', 'no-store');
      res.json({ grants: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/mcp/grants/:grantId/revoke', requirePlatformAdmin, async (req, res, next) => {
    try {
      const grantId = req.params.grantId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(grantId)) {
        throw new HttpError(404, 'Not found');
      }
      const { rowCount } = await withPlatformAdmin(pool, (client) =>
        client.query('SELECT 1 FROM mcp_grants WHERE id = $1', [grantId]),
      );
      if (rowCount === 0) throw new HttpError(404, 'Not found');
      await revokeGrant(pool, grantId);
      req.log?.info({ grantId }, 'MCP grant revoked by a platform admin');
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  // Tenant admin: MCP grants (P12c). A block stops one grant for this tenant
  // only; the view shows counts per grant, never who the client is.
  router.get(
    '/t/:tenant/mcp/grants',
    requireRightOrPlatform(pool, 'admin'),
    async (req, res, next) => {
      try {
        const { rows } = await withTenant(pool, req.tenant.id, (client) =>
          client.query(
            `SELECT g.id AS grant_id, c.client_name, g.accepted_at, g.last_used_at, g.revoked_at,
                  EXISTS (SELECT 1 FROM mcp_tenant_blocks b
                           WHERE b.tenant_id = $1 AND b.grant_id = g.id) AS blocked,
                  COALESCE((SELECT sum(u.calls)::int FROM mcp_usage u
                             WHERE u.tenant_id = $1 AND u.grant_id = g.id
                               AND u.day >= current_date - 30), 0) AS calls_30d
             FROM mcp_grants g
             JOIN mcp_clients c ON c.client_id = g.client_id
            WHERE EXISTS (SELECT 1 FROM mcp_usage u WHERE u.tenant_id = $1 AND u.grant_id = g.id)
               OR EXISTS (SELECT 1 FROM mcp_tenant_blocks b WHERE b.tenant_id = $1 AND b.grant_id = g.id)
            ORDER BY g.accepted_at DESC`,
            [req.tenant.id],
          ),
        );
        res.set('Cache-Control', 'no-store');
        res.json({ grants: rows });
      } catch (err) {
        next(err);
      }
    },
  );

  const setMcpBlock = (blocked) => async (req, res, next) => {
    try {
      const grantId = req.params.grantId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(grantId)) {
        throw new HttpError(404, 'Not found');
      }
      await withTenant(pool, req.tenant.id, async (client) => {
        const grant = await client.query('SELECT 1 FROM mcp_grants WHERE id = $1', [grantId]);
        if (grant.rowCount === 0) throw new HttpError(404, 'Not found');
        if (blocked) {
          await client.query(
            'INSERT INTO mcp_tenant_blocks (tenant_id, grant_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [req.tenant.id, grantId],
          );
        } else {
          await client.query('DELETE FROM mcp_tenant_blocks WHERE grant_id = $1', [grantId]);
        }
        await record(client, {
          tenantId: req.tenant.id,
          actorSub: req.user.sub,
          action: blocked ? 'mcp.grant_blocked' : 'mcp.grant_unblocked',
          target: grantId,
        });
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };
  router.put(
    '/t/:tenant/mcp/grants/:grantId/block',
    requireRightOrPlatform(pool, 'admin'),
    setMcpBlock(true),
  );
  router.delete(
    '/t/:tenant/mcp/grants/:grantId/block',
    requireRightOrPlatform(pool, 'admin'),
    setMcpBlock(false),
  );

  router.patch(
    '/t/:tenant/settings',
    requireRightOrPlatform(pool, 'admin'),
    async (req, res, next) => {
      try {
        const body = parseBody(tdmSettingsPatchSchema, req.body);
        const settings = await withTenant(pool, req.tenant.id, async (client) => {
          const { rows } = await client.query(
            `SELECT ${SETTING_FIELDS.join(', ')} FROM tenants WHERE id = $1`,
            [req.tenant.id],
          );
          const before = pickSettings(rows[0]);
          const merged = { ...before };
          for (const field of SETTING_FIELDS) {
            if (body[field] !== undefined) merged[field] = body[field];
          }
          const assignments = SETTING_FIELDS.map((field, i) => field + ' = $' + (i + 2));
          const { rows: updated } = await client.query(
            'UPDATE tenants SET ' +
              assignments.join(', ') +
              ' WHERE id = $1 RETURNING ' +
              SETTING_FIELDS.join(', '),
            [req.tenant.id, ...SETTING_FIELDS.map((field) => merged[field])],
          );
          const after = pickSettings(updated[0]);
          // The audit event names the fields that changed, never their values
          // (the contact is personal data).
          const changed = SETTING_FIELDS.filter((field) => before[field] !== after[field]);
          if (changed.length > 0) {
            await record(client, {
              tenantId: req.tenant.id,
              actorSub: req.user.sub,
              action: 'tenant.settings_update',
              target: req.tenant.slug,
              after: { changed },
            });
          }
          return after;
        });
        res.json({
          settings,
          notice: resolveNotice({
            baseUrl: config.baseUrl,
            tenant: req.tenant.slug,
            rights: settings,
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Tenant admin: public gate (password + embed control).

  router.get('/t/:tenant/gate', requireRightOrPlatform(pool, 'admin'), async (req, res, next) => {
    try {
      const { rows } = await withTenant(pool, req.tenant.id, (client) =>
        client.query(
          'SELECT public_gate_password_hash IS NOT NULL AS password_set, public_gate_allow_embed FROM tenants WHERE id = $1',
          [req.tenant.id],
        ),
      );
      const row = rows[0];
      res.set('Cache-Control', 'no-store');
      res.json({
        gate: {
          passwordSet: Boolean(row?.password_set),
          allowEmbed: row?.public_gate_allow_embed !== false,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/t/:tenant/gate', requireRightOrPlatform(pool, 'admin'), async (req, res, next) => {
    try {
      const body = parseBody(tenantGateSchema, req.body);
      const gate = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows: currentRows } = await client.query(
          'SELECT public_gate_password_hash, public_gate_allow_embed FROM tenants WHERE id = $1',
          [req.tenant.id],
        );
        const current = currentRows[0];
        let nextHash = current?.public_gate_password_hash ?? null;
        if (body.password === null) {
          nextHash = null;
        } else if (typeof body.password === 'string') {
          nextHash = hashGatePassword(body.password);
        }
        const nextAllowEmbed =
          body.allowEmbed !== undefined
            ? body.allowEmbed
            : current?.public_gate_allow_embed !== false;
        const { rows: updated } = await client.query(
          `UPDATE tenants
              SET public_gate_password_hash = $2,
                  public_gate_allow_embed = $3
            WHERE id = $1
          RETURNING public_gate_password_hash IS NOT NULL AS password_set, public_gate_allow_embed`,
          [req.tenant.id, nextHash, nextAllowEmbed],
        );
        await record(client, {
          tenantId: req.tenant.id,
          actorSub: req.user.sub,
          action: 'tenant.public_gate_update',
          target: req.tenant.slug,
          after: {
            passwordChanged: body.password !== undefined,
            passwordCleared: body.password === null,
            allowEmbed: nextAllowEmbed,
          },
        });
        return {
          passwordSet: Boolean(updated[0]?.password_set),
          allowEmbed: updated[0]?.public_gate_allow_embed !== false,
        };
      });
      res.set('Cache-Control', 'no-store');
      res.json({ gate });
    } catch (err) {
      next(err);
    }
  });

  // Tenant admin: graveyards.

  router.get('/t/:tenant/graveyards', requireRight(pool, 'view'), async (req, res, next) => {
    try {
      const { rows } = await withTenant(pool, req.tenant.id, (client) =>
        client.query('SELECT id, slug, name, sort, created_at FROM graveyards ORDER BY sort, slug'),
      );
      res.json({ graveyards: rows });
    } catch (err) {
      next(err);
    }
  });

  router.post('/t/:tenant/graveyards', requireRight(pool, 'admin'), async (req, res, next) => {
    try {
      const body = parseBody(graveyardCreateSchema, req.body);
      const graveyard = await withTenant(pool, req.tenant.id, async (client) => {
        const { rows } = await client.query(
          `INSERT INTO graveyards (tenant_id, slug, name, sort)
           VALUES ($1, $2, $3, $4)
           RETURNING id, slug, name, sort, created_at`,
          [req.tenant.id, body.slug, body.name, body.sort],
        );
        const created = rows[0];
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: created.id,
          actorSub: req.user.sub,
          action: 'graveyard.create',
          target: created.slug,
          after: { slug: created.slug, name: created.name, sort: created.sort },
        });
        return created;
      }).catch(mapUnique('A graveyard with this slug already exists'));
      res.status(201).json({ graveyard });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/t/:tenant/graveyards/:graveyard',
    requireRight(pool, 'admin'),
    async (req, res, next) => {
      try {
        const slug = slugParam(req.params.graveyard);
        const body = parseBody(graveyardPatchSchema, req.body);
        const graveyard = await withTenant(pool, req.tenant.id, async (client) => {
          const before = await findGraveyard(client, slug);
          const { rows } = await client.query(
            `UPDATE graveyards SET name = $1, sort = $2 WHERE id = $3
             RETURNING id, slug, name, sort, created_at`,
            [body.name ?? before.name, body.sort ?? before.sort, before.id],
          );
          const after = rows[0];
          await record(client, {
            tenantId: req.tenant.id,
            graveyardId: before.id,
            actorSub: req.user.sub,
            action: 'graveyard.update',
            target: slug,
            before: { name: before.name, sort: before.sort },
            after: { name: after.name, sort: after.sort },
          });
          return after;
        });
        res.json({ graveyard });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/t/:tenant/graveyards/:graveyard',
    requireRight(pool, 'admin'),
    async (req, res, next) => {
      try {
        const slug = slugParam(req.params.graveyard);
        await withTenant(pool, req.tenant.id, async (client) => {
          const before = await findGraveyard(client, slug);
          await client.query('DELETE FROM graveyards WHERE id = $1', [before.id]);
          await record(client, {
            tenantId: req.tenant.id,
            graveyardId: before.id,
            actorSub: req.user.sub,
            action: 'graveyard.delete',
            target: slug,
            before: { name: before.name, sort: before.sort },
          });
        });
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    },
  );

  // Tenant admin or graveyard admin: per-graveyard grants.

  const grantsGuard = requireRight(pool, 'admin', { graveyardParam: 'graveyard' });

  router.get('/t/:tenant/g/:graveyard/grants', grantsGuard, async (req, res, next) => {
    try {
      const { rows } = await withTenant(pool, req.tenant.id, (client) =>
        client.query(
          `SELECT user_sub, rights, created_at FROM graveyard_grants
            WHERE graveyard_id = $1 ORDER BY user_sub`,
          [req.graveyard.id],
        ),
      );
      res.json({ grants: rows });
    } catch (err) {
      next(err);
    }
  });

  router.put('/t/:tenant/g/:graveyard/grants/:sub', grantsGuard, async (req, res, next) => {
    try {
      const sub = subParam(req.params.sub);
      const body = parseBody(grantPutSchema, req.body);
      const rights = RIGHTS.filter((right) => body.rights.includes(right));
      const { created, grant } = await withTenant(pool, req.tenant.id, async (client) => {
        const before = (
          await client.query(
            'SELECT rights FROM graveyard_grants WHERE graveyard_id = $1 AND user_sub = $2',
            [req.graveyard.id, sub],
          )
        ).rows[0];
        const { rows } = await client.query(
          `INSERT INTO graveyard_grants (tenant_id, graveyard_id, user_sub, rights)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (graveyard_id, user_sub) DO UPDATE SET rights = EXCLUDED.rights
           RETURNING user_sub, rights, created_at`,
          [req.tenant.id, req.graveyard.id, sub, rights],
        );
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'grant.upsert',
          target: sub,
          before: before ? { rights: before.rights } : null,
          after: { rights },
        });
        return { created: !before, grant: rows[0] };
      });
      res.status(created ? 201 : 200).json({ grant });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/t/:tenant/g/:graveyard/grants/:sub', grantsGuard, async (req, res, next) => {
    try {
      const sub = subParam(req.params.sub);
      await withTenant(pool, req.tenant.id, async (client) => {
        const before = (
          await client.query(
            'SELECT rights FROM graveyard_grants WHERE graveyard_id = $1 AND user_sub = $2',
            [req.graveyard.id, sub],
          )
        ).rows[0];
        if (!before) throw new HttpError(404, 'Grant not found');
        await client.query(
          'DELETE FROM graveyard_grants WHERE graveyard_id = $1 AND user_sub = $2',
          [req.graveyard.id, sub],
        );
        await record(client, {
          tenantId: req.tenant.id,
          graveyardId: req.graveyard.id,
          actorSub: req.user.sub,
          action: 'grant.delete',
          target: sub,
          before: { rights: before.rights },
        });
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.use(createMapRouter({ pool, storage }));
  router.use(createAiMappingRouter({ config, pool, storage, reader: aiReader, logger }));
  router.use(createGraveRouter({ pool }));
  router.use(createFeatureRouter({ pool }));
  router.use(createRequestRouter({ pool }));

  return router;
}
