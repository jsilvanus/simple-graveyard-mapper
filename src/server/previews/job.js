/**
 * PNG preview generation job: render SVG to B&W PNG for public display.
 *
 * Can be called:
 * 1. From the publish endpoint (synchronous for immediate generation)
 * 2. From a job queue (asynchronous background processing)
 * 3. From a maintenance task (batch regeneration)
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { generatePngFromSvg, prepareSvgForPreview } from './pngGeneration.js';
import {
  savePreview,
  updatePreviewStatus,
  markPreviewStale,
  promotePreviewToPermanent,
} from './service.js';
import { findWorking, findVersion, listVersions } from '../maps/service.js';
import { withTenant } from '../db/withTenant.js';

/**
 * Generate and save PNG preview for a graveyard.
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenantId
 * @param {string} graveyardId
 * @param {Object} options
 * @param {string} [options.version] - 'working' (default) or 'published' (latest)
 * @param {boolean} [options.force] - Force regeneration even if preview exists
 * @param {boolean} [options.isPublished] - true for permanent map PNG, false for ephemeral
 * @param {string} [options.generatedBy] - User sub for audit
 * @returns {Promise<{ id: string, fileSizeBytes: number, generationMs: number, status: string }>}
 */
export async function generatePreview(pool, tenantId, graveyardId, options = {}) {
  const {
    version = 'working',
    force = false,
    isPublished = false,
    generatedBy = 'system',
  } = options;

  return withTenant(pool, tenantId, async (client) => {
    // Mark as generating
    if (!force) {
      try {
        await updatePreviewStatus(client, graveyardId, 'generating');
      } catch {
        // Table may not exist yet; create on first use
      }
    }

    try {
      // Get the SVG content
      let mapData;
      if (version === 'published') {
        // Find the latest published version
        const versions = await listVersions(client, graveyardId);
        if (versions.length === 0) {
          throw new Error(`No published versions found for graveyard ${graveyardId}`);
        }
        const latestVersion = versions[0];
        mapData = await findVersion(client, graveyardId, latestVersion.version_no);
      } else {
        mapData = await findWorking(client, graveyardId);
      }

      if (!mapData) {
        throw new Error(`No ${version} map found for graveyard ${graveyardId}`);
      }

      const svgContent = mapData.svg;

      // Prepare SVG for rendering
      const preparedSvg = prepareSvgForPreview(svgContent);

      // Generate PNG
      const result = await generatePngFromSvg(preparedSvg, {
        width: 1600,
        height: 1200,
        scale: 1,
      });

      // Save to database
      await savePreview(client, graveyardId, tenantId, {
        ...result,
        svgContent,
        baseVersionNo: mapData.base_version_no,
        generatedBy,
        isPublished,
      });

      return {
        id: graveyardId,
        fileSizeBytes: result.fileSizeBytes,
        generationMs: result.generationMs,
        status: 'ready',
      };
    } catch (error) {
      // Log error and mark preview as failed
      try {
        await updatePreviewStatus(client, graveyardId, 'failed', error.message);
      } catch {
        // Ignore if table doesn't exist
      }
      throw error;
    }
  });
}

/**
 * Regenerate previews for a batch of graveyards (maintenance task).
 *
 * @param {import('pg').Pool} pool
 * @param {string} tenantId
 * @param {string[]} graveyardIds
 * @param {Object} options
 * @returns {Promise<{ successful: number, failed: number, errors: Record<string, string> }>}
 */
export async function regeneratePreviews(pool, tenantId, graveyardIds, options = {}) {
  const results = {
    successful: 0,
    failed: 0,
    errors: {},
  };

  for (const graveyardId of graveyardIds) {
    try {
      await generatePreview(pool, tenantId, graveyardId, { force: true, ...options });
      results.successful++;
    } catch (error) {
      results.failed++;
      results.errors[graveyardId] = error.message;
    }
  }

  return results;
}

/**
 * Invalidate preview when map is published (must regenerate).
 *
 * @param {import('pg').PoolClient} client
 * @param {string} graveyardId
 * @returns {Promise<void>}
 */
export async function invalidatePreview(client, graveyardId) {
  try {
    await markPreviewStale(client, graveyardId);
  } catch {
    // Table may not exist; ignore
  }
}

export { promotePreviewToPermanent };

// Command line: npm run job:preview-gen -- <tenant-id> <graveyard-id>
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { loadConfig } = await import('../config.js');
  const { createPool } = await import('../db/pool.js');

  const tenantId = process.argv[2];
  const graveyardId = process.argv[3];

  if (!tenantId || !graveyardId) {
    console.error('Usage: npm run job:preview-gen -- <tenant-id> <graveyard-id>');
    process.exit(1);
  }

  const config = loadConfig();
  const pool = createPool(config);

  try {
    const result = await generatePreview(pool, tenantId, graveyardId, { force: true });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('Preview generation failed:', error.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}
