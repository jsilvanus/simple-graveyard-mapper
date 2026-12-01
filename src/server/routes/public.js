import { Router } from 'express';
import { withTenant } from '../db/withTenant.js';
import { resolveGraveyard } from '../auth/db.js';
import { referencedAssetIds } from '../maps/assets.js';
import { SLUG_PATTERN } from '../services/tenancy.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Public, unauthenticated routes, mounted at /api/public. Only data that the
 * latest published version shows is served. P5 adds its routes here.
 *
 * @param {{ pool: import('pg').Pool, storage: { get: Function } }} deps
 * @returns {import('express').Router}
 */
export function createPublicRouter({ pool, storage }) {
  const router = Router();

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
          'SELECT svg FROM map_versions WHERE graveyard_id = $1 ORDER BY version_no DESC LIMIT 1',
          [resolved.graveyardId],
        );
        if (!rows[0] || !referencedAssetIds(rows[0].svg).has(id)) return null;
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
      res.set('Cache-Control', 'public, max-age=86400');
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

  return router;
}
