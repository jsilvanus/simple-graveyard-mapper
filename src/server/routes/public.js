import { GRAVE_SHAPE_LAYER } from '../../shared/svg/graveShapes.js';
import { Router } from 'express';
import { withTenant } from '../db/withTenant.js';
import { findTenantBySlug, resolveGraveyard, withPlatformAdmin } from '../auth/db.js';
import {
  checkTenantPublicAccess,
  GATE_RATE_LIMIT,
  GATE_TTL_MS,
  gateVersion,
  isCrossOriginRequest,
  loadTenantGate,
  sealGateToken,
  tenantGateCookieName,
  verifyGatePassword,
} from '../auth/gate.js';
import { createLoginGuard } from '../auth/local.js';
import { cookieOptions } from '../auth/session.js';
import { referencedAssetIds, referencedTilesetIds } from '../maps/assets.js';
import { publicFeature, publicPhotoAssetIds } from '../features/service.js';
import { matchAllowedOrigin, publicCors } from '../middleware/publicCors.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { SLUG_PATTERN } from '../services/tenancy.js';
import {
  etagMatches,
  mapEtag,
  parseBackgroundParam,
  parseLayersParam,
} from '../services/publicMaps.js';
import { index, parse, parseGraveCode, publicView, serialize } from '../../shared/svg/index.js';
import { parseSearchQuery } from '../search/query.js';
import {
  assetReferenceCache,
  graveyardCachePrefix,
  publicMapCache,
} from '../services/publicMapCache.js';
import { searchGraves } from '../search/search.js';
import { locateGrave } from '../search/locate.js';
import { createPublicRequestRouter } from '../requests/publicRouter.js';
import { buildOdrlPolicy, resolveNotice } from '../tdm/notice.js';
import { loadTenantRights } from '../tdm/service.js';
import { applyLangChoice, requestLang } from '../i18n/request.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Requests per client IP per minute on /api/public. */
export const PUBLIC_RATE_LIMIT = { capacity: 120, windowMs: 60_000 };

/** Public responses are read from other origins (the embed, a second site). */
const crossOrigin = (_req, res, next) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
};

/**
 * Public, unauthenticated, read-only routes, mounted at /api/public. Only data
 * from the latest published version is served; the working copy never is.
 * CORS and the rate limit apply to every route here (and only here).
 *
 * @param {{ pool: import('pg').Pool, storage: { get: Function }, corsOrigins?: readonly string[] }} deps
 * @returns {import('express').Router}
 */
export function createPublicRouter({
  pool,
  storage,
  corsOrigins = [],
  mail,
  baseUrl,
  secret,
  isProduction = false,
  logger,
}) {
  const router = Router();
  const allowedOrigins = new Set(corsOrigins);
  const gateGuard = createLoginGuard();
  const gateRateLimit = rateLimit(GATE_RATE_LIMIT);

  // Tenant public gate unlock (POST) with CORS for allowed embed origins.
  const gateCors = (req, res, next) => {
    res.append('Vary', 'Origin');
    const origin = matchAllowedOrigin(req.get('Origin'), allowedOrigins);
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Expose-Headers', 'Retry-After');
    }
    if (req.method === 'OPTIONS') {
      if (origin) {
        res.set('Access-Control-Allow-Methods', 'POST');
        res.set('Access-Control-Allow-Headers', 'Content-Type');
        res.set('Access-Control-Max-Age', '600');
      }
      res.status(204).end();
      return;
    }
    next();
  };
  router.options('/:tenant/gate', gateCors);
  router.post('/:tenant/gate', gateCors, gateRateLimit, async (req, res, next) => {
    try {
      const { tenant } = req.params;
      if (!SLUG_PATTERN.test(tenant)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const gate = await loadTenantGate(pool, tenant);
      if (!gate) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      if (!gate.allowEmbed && isCrossOriginRequest(req, { baseUrl })) {
        res.set('Cache-Control', 'no-store');
        res.status(403).json({ error: 'Embeds are disabled for this tenant', embedDisabled: true });
        return;
      }
      if (!gate.passwordHash || !secret) {
        res.json({ ok: true, gated: false, token: null });
        return;
      }
      const key = `tenant:${tenant}:${req.ip ?? 'unknown'}`;
      const state = gateGuard.check(key);
      if (state.locked) {
        res.set('Retry-After', String(state.retryAfterSeconds));
        res.status(429).json({ error: 'Too many failed attempts, try again later' });
        return;
      }
      if (!verifyGatePassword(req.body?.password, gate.passwordHash)) {
        gateGuard.fail(key);
        res.status(401).json({ error: 'Invalid password' });
        return;
      }
      gateGuard.succeed(key);
      const version = gateVersion(gate.passwordHash);
      const cookieVal = sealGateToken(secret, `tenant-gate:${tenant}`, version);
      const tokenVal = sealGateToken(secret, `tenant-gate-token:${tenant}`, version);
      res.cookie(tenantGateCookieName(tenant), cookieVal, {
        ...cookieOptions({ baseUrl: baseUrl ?? 'http://localhost', isProduction }),
        maxAge: GATE_TTL_MS,
      });
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, gated: true, token: tokenVal });
    } catch (err) {
      next(err);
    }
  });

  // Owner requests (POST) carry their own CORS. They are mounted before the GET-only CORS below.
  router.use(createPublicRequestRouter({ pool, corsOrigins, mail, baseUrl, secret, logger }));
  // CORS first, so even a 429 or 404 carries the headers a browser needs to show it.
  router.use(publicCors(corsOrigins));
  router.use(crossOrigin);
  // Every public answer may carry a notice in the requested language.
  router.use((req, res, next) => {
    applyLangChoice(req, res);
    next();
  });
  router.use(rateLimit(PUBLIC_RATE_LIMIT));

  /**
   * The TDM notice of a tenant in one language (tenant texts, or the generic defaults).
   * @param {string} tenant
   * @param {string} lang
   */
  async function noticeFor(tenant, lang) {
    return resolveNotice({ baseUrl, tenant, lang, rights: await loadTenantRights(pool, tenant) });
  }

  /**
   * Resolves tenant and graveyard slugs to ids, or sends 404 and returns null.
   * @returns {Promise<{ tenantId: string, graveyardId: string, graveyardName: string } | null>}
   */
  async function resolveOr404(req, res) {
    const { tenant, graveyard } = req.params;
    if (!SLUG_PATTERN.test(tenant) || !SLUG_PATTERN.test(graveyard)) {
      res.status(404).json({ error: 'Not found' });
      return null;
    }
    const resolved = await resolveGraveyard(pool, tenant, graveyard);
    if (!resolved) {
      res.status(404).json({ error: 'Not found' });
      return null;
    }
    const access = await checkTenantPublicAccess(req, res, { pool, secret, baseUrl, tenant });
    if (!access.ok) return null;
    req.tenantGate = access;
    return resolved;
  }

  function setPublicCache(req, res, publicHeader) {
    res.set('Cache-Control', req.tenantGate?.gated ? 'private, no-store' : publicHeader);
  }

  /**
   * Latest published version of a graveyard.
   * @param {import('pg').PoolClient} client a transaction with the tenant set
   * @param {string} graveyardId
   */
  async function latestVersion(client, graveyardId) {
    const { rows } = await client.query(
      `SELECT version_no, svg, created_at FROM map_versions
        WHERE graveyard_id = $1 ORDER BY version_no DESC LIMIT 1`,
      [graveyardId],
    );
    return rows[0] ?? null;
  }

  // The tenant's TDM policy (ODRL, TDMRep profile). Always served, even when the
  // tenant points its tdm-policy header at its own URL.
  router.get('/:tenant/tdm-policy.json', async (req, res, next) => {
    try {
      const { tenant } = req.params;
      if (!SLUG_PATTERN.test(tenant)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const rights = await loadTenantRights(pool, tenant);
      if (!rights) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const policy = buildOdrlPolicy({
        baseUrl,
        tenant,
        tenantName: rights.tenant_name,
        rights,
      });
      res.set('Cache-Control', 'public, max-age=3600');
      res.type('application/ld+json').send(JSON.stringify(policy));
    } catch (err) {
      next(err);
    }
  });

  // Public catalog of tenants and their graveyards that have a published map.
  router.get('/catalog', async (_req, res, next) => {
    try {
      const { rows: allTenants } = await withPlatformAdmin(pool, (client) =>
        client.query(
          `SELECT id, slug, name,
                  public_gate_password_hash IS NOT NULL AS gated,
                  public_gate_allow_embed
             FROM tenants
            ORDER BY name, slug`,
        ),
      );
      const tenants = [];
      for (const tenant of allTenants) {
        const { rows: graveyards } = await withTenant(pool, tenant.id, (client) =>
          client.query(
            `SELECT g.slug, g.name FROM graveyards g
              WHERE EXISTS (SELECT 1 FROM map_versions v WHERE v.graveyard_id = g.id)
              ORDER BY g.sort, g.name`,
          ),
        );
        if (graveyards.length > 0) {
          tenants.push({
            slug: tenant.slug,
            name: tenant.name,
            gated: Boolean(tenant.gated),
            allowEmbed: tenant.public_gate_allow_embed !== false,
            graveyards,
          });
        }
      }
      const anyGated = tenants.some((t) => t.gated);
      res.set('Cache-Control', anyGated ? 'no-store' : 'public, max-age=60');
      res.json({ tenants });
    } catch (err) {
      next(err);
    }
  });

  // Graveyards of a tenant that have something published.
  router.get('/:tenant', async (req, res, next) => {
    try {
      const { tenant } = req.params;
      if (!SLUG_PATTERN.test(tenant)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const found = await findTenantBySlug(pool, tenant);
      if (!found) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const access = await checkTenantPublicAccess(req, res, { pool, secret, baseUrl, tenant });
      if (!access.ok) return;
      req.tenantGate = access;
      const graveyards = await withTenant(pool, found.id, async (client) => {
        const { rows } = await client.query(
          `SELECT g.slug, g.name FROM graveyards g
            WHERE EXISTS (SELECT 1 FROM map_versions v WHERE v.graveyard_id = g.id)
            ORDER BY g.sort, g.name`,
        );
        return rows;
      });
      setPublicCache(req, res, 'public, max-age=60');
      res.json({ tenant: { slug: found.slug, name: found.name }, graveyards });
    } catch (err) {
      next(err);
    }
  });

  // Layer list, background placement and the version of the latest publish.
  router.get('/:tenant/:graveyard/meta', async (req, res, next) => {
    try {
      const resolved = await resolveOr404(req, res);
      if (!resolved) return;
      const meta = await withTenant(pool, resolved.tenantId, async (client) => {
        const version = await latestVersion(client, resolved.graveyardId);
        if (!version) return null;
        const entries = index(parse(version.svg)).layers;
        const layers = entries
          // Grave shapes are derived for the stepped search, not a layer a visitor picks.
          .filter(
            (entry) =>
              entry.layer !== 'background' &&
              entry.layer !== 'graves' &&
              entry.layer !== GRAVE_SHAPE_LAYER,
          )
          .sort((a, b) => Number(a.sort) - Number(b.sort))
          .map((entry) => ({
            kind: entry.layer,
            name: entry.name,
            visible_default: entry.visibleDefault,
          }));

        const bgLayer = entries.find((entry) => entry.layer === 'background');
        const bgItems = bgLayer?.backgrounds ?? [];
        const assetIds = [
          ...new Set(
            bgItems
              .map((item) => item.asset)
              .filter((id) => typeof id === 'string' && UUID_PATTERN.test(id)),
          ),
        ];
        const tilesetIds = [
          ...new Set(
            bgItems
              .map((item) => item.tileset)
              .filter((id) => typeof id === 'string' && UUID_PATTERN.test(id)),
          ),
        ];

        const assetMap = new Map();
        if (assetIds.length > 0) {
          const { rows } = await client.query(
            'SELECT id, width, height FROM assets WHERE id = ANY($1::uuid[]) AND graveyard_id = $2',
            [assetIds, resolved.graveyardId],
          );
          for (const row of rows) assetMap.set(row.id, row);
        }

        const tilesetMap = new Map();
        if (tilesetIds.length > 0) {
          const { rows } = await client.query(
            'SELECT id, name, width, height, manifest FROM background_tilesets WHERE id = ANY($1::uuid[]) AND graveyard_id = $2',
            [tilesetIds, resolved.graveyardId],
          );
          for (const row of rows) tilesetMap.set(row.id, row);
        }

        const backgrounds = [];
        for (const item of bgItems) {
          if (item.tileset && tilesetMap.has(item.tileset)) {
            const ts = tilesetMap.get(item.tileset);
            backgrounds.push({
              id: item.id ?? ts.id,
              name: item.name ?? ts.name,
              type: 'tileset',
              tileset: ts.id,
              dx: item.dx,
              dy: item.dy,
              scale: item.scale,
              opacity: item.opacity,
              visible_default: item.visibleDefault,
              width: ts.width,
              height: ts.height,
              tiles: ts.manifest?.tiles ?? [],
            });
          } else if (item.asset && assetMap.has(item.asset)) {
            const a = assetMap.get(item.asset);
            backgrounds.push({
              id: item.id ?? item.asset,
              name: item.name ?? null,
              type: 'image',
              asset: item.asset,
              dx: item.dx,
              dy: item.dy,
              scale: item.scale,
              opacity: item.opacity,
              visible_default: item.visibleDefault,
              width: a.width,
              height: a.height,
            });
          }
        }
        const background = backgrounds[0] ?? null;
        const { rows: colourRows } = await client.query(
          'SELECT highlight_colors FROM graveyards WHERE id = $1',
          [resolved.graveyardId],
        );
        return {
          highlight_colors: colourRows[0]?.highlight_colors ?? {},
          version_no: version.version_no,
          published_at: version.created_at,
          layers,
          background,
          backgrounds,
        };
      });
      if (!meta) {
        res.status(404).json({ error: 'Not published' });
        return;
      }
      setPublicCache(req, res, 'public, max-age=60');
      res.json({
        name: resolved.graveyardName,
        ...meta,
        notice: await noticeFor(req.params.tenant, requestLang(req)),
      });
    } catch (err) {
      next(err);
    }
  });

  // The published map as SVG, with only the requested layers.
  router.get('/:tenant/:graveyard/map', async (req, res, next) => {
    try {
      const resolved = await resolveOr404(req, res);
      if (!resolved) return;
      const layersRaw = req.query.layers;
      const layers = parseLayersParam(layersRaw);
      const background = parseBackgroundParam(req.query.background);

      const version = await withTenant(pool, resolved.tenantId, (client) =>
        latestVersion(client, resolved.graveyardId),
      );
      if (!version) {
        res.status(404).json({ error: 'Not published' });
        return;
      }
      const etag = mapEtag(version.version_no, {
        layers: typeof layersRaw === 'string' ? layersRaw : '',
        background,
      });
      setPublicCache(req, res, 'public, max-age=60');
      res.set('ETag', etag);
      if (etagMatches(req.get('If-None-Match'), etag)) {
        res.status(304).end();
        return;
      }
      // A published version never changes, so its body is cached by version number.
      const cacheKey = `${graveyardCachePrefix(resolved.graveyardId)}${version.version_no}|${typeof layersRaw === 'string' ? layersRaw : ''}|${background}`;
      let body = publicMapCache.get(cacheKey);
      if (body === undefined) {
        const view = publicView(parse(version.svg), { layers, includeBackground: background });
        body = serialize(view);
        publicMapCache.set(cacheKey, body);
      }
      res.set('Content-Type', 'image/svg+xml; charset=utf-8');
      res.send(body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:tenant/:graveyard/assets/:id', async (req, res, next) => {
    try {
      const { tenant, graveyard, id } = req.params;
      if (!SLUG_PATTERN.test(tenant) || !SLUG_PATTERN.test(graveyard) || !UUID_PATTERN.test(id)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      // Resolve the slugs outside any tenant transaction (resolve_graveyard is the public lookup).
      const resolved = await resolveGraveyard(pool, tenant, graveyard);
      if (!resolved) {
        res.status(404).json({ error: 'Not found' });
        return;
      }

      const asset = await withTenant(pool, resolved.tenantId, async (client) => {
        const { rows } = await client.query(
          'SELECT version_no, svg FROM map_versions WHERE graveyard_id = $1 ORDER BY version_no DESC LIMIT 1',
          [resolved.graveyardId],
        );
        if (!rows[0]) return null;
        const refKey = `${graveyardCachePrefix(resolved.graveyardId)}${rows[0].version_no}`;
        let fromSvg = assetReferenceCache.get(refKey);
        if (!fromSvg) {
          fromSvg = referencedAssetIds(rows[0].svg);
          assetReferenceCache.set(refKey, fromSvg);
        }
        const tsIds = [...referencedTilesetIds(rows[0].svg)].filter((tid) =>
          UUID_PATTERN.test(tid),
        );
        let tileAllowed = false;
        if (!fromSvg.has(id) && tsIds.length > 0) {
          const { rows: tsRows } = await client.query(
            `SELECT 1 FROM background_tilesets
             WHERE id = ANY($1::uuid[]) AND graveyard_id = $2
               AND EXISTS (
                 SELECT 1 FROM jsonb_array_elements(manifest->'tiles') AS tile
                 WHERE tile->>'asset' = $3
               )
             LIMIT 1`,
            [tsIds, resolved.graveyardId, id],
          );
          tileAllowed = tsRows.length > 0;
        }
        const allowed =
          fromSvg.has(id) ||
          tileAllowed ||
          (await publicPhotoAssetIds(client, resolved.graveyardId, rows[0].svg)).has(id);
        if (!allowed) return null;
        const found = await client.query(
          'SELECT storage_key, mime, sha256 FROM assets WHERE id = $1 AND graveyard_id = $2',
          [id, resolved.graveyardId],
        );
        return found.rows[0] ?? null;
      });
      if (!asset) {
        res.status(404).json({ error: 'Not found' });
        return;
      }

      const etag = `"${asset.sha256}"`;
      setPublicCache(req, res, 'public, max-age=86400');
      res.set('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }
      const object = await storage.get(asset.storage_key);
      if (!object) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.set('Content-Type', asset.mime);
      res.send(object.body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:tenant/:graveyard/features/:id', async (req, res, next) => {
    try {
      const { tenant, graveyard, id } = req.params;
      if (!SLUG_PATTERN.test(tenant) || !SLUG_PATTERN.test(graveyard) || !UUID_PATTERN.test(id)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const resolved = await resolveGraveyard(pool, tenant, graveyard);
      if (!resolved) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const access = await checkTenantPublicAccess(req, res, { pool, secret, baseUrl, tenant });
      if (!access.ok) return;
      req.tenantGate = access;
      const feature = await withTenant(pool, resolved.tenantId, (client) =>
        publicFeature(client, resolved.graveyardId, id),
      );
      if (!feature) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      setPublicCache(req, res, 'public, max-age=300');
      res.json({ ...feature, notice: await noticeFor(tenant, requestLang(req)) });
    } catch (err) {
      next(err);
    }
  });

  // Name search over the active, not denied graves. Names are returned here by design.
  router.get('/:tenant/:graveyard/graves/search', async (req, res, next) => {
    try {
      const query = parseSearchQuery(req.query);
      const resolved = await resolveOr404(req, res);
      if (!resolved) return;
      const page = await withTenant(pool, resolved.tenantId, (client) =>
        searchGraves(client, resolved.graveyardId, query),
      );
      res.set('Cache-Control', 'no-store');
      res.json({ ...page, notice: await noticeFor(req.params.tenant, requestLang(req)) });
    } catch (err) {
      next(err);
    }
  });

  // Where a grave code is on the published map. No names; hidden, denied or
  // unknown codes and lines that are not on the map are a plain 404.
  router.get('/:tenant/:graveyard/locate/:code', async (req, res, next) => {
    try {
      const parsed = parseGraveCode(req.params.code);
      const resolved = await resolveOr404(req, res);
      if (!resolved) return;
      if (!parsed.ok) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const located = await withTenant(pool, resolved.tenantId, (client) =>
        locateGrave(client, resolved.graveyardId, parsed.value),
      );
      if (!located) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.set('Cache-Control', 'no-store');
      res.json({ ...located, notice: await noticeFor(req.params.tenant, requestLang(req)) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
