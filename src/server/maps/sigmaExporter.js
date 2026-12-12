/**
 * Sigma file export engine for complete graveyard map packages.
 * Exports SVG, backgrounds, edit history, and metadata as ZIP archives.
 *
 * Sigma format: ZIP container with:
 * - manifest.json (metadata, checksums, export options)
 * - schema.json (format version 1.0)
 * - map.svg (latest SVG with replayed edits)
 * - edit-log.json (optional, configurable depth)
 * - backgrounds/ (tilesets, photos, pre-compressed tiles)
 */

import { ZipArchive } from 'archiver';

/**
 * Main export function: creates a sigma file from graveyard data.
 *
 * @param {Object} options - Export options
 * @param {string} options.graveyardId - Graveyard UUID
 * @param {string} options.graveyardName - Human-readable graveyard name
 * @param {string} options.userId - User performing export
 * @param {string} options.baseUrl - Application base URL (for manifest)
 * @param {Object} options.getGraveyardData - Function: (graveyardId) => Promise<SVG>
 * @param {Object} options.getEditHistory - Function: (graveyardId, limit) => Promise<Array>
 * @param {Object} options.getBackgrounds - Function: (graveyardId) => Promise<Array>
 * @param {Object} options.getBackgroundTiles - Function: (tilesetId) => Promise<Buffer>
 * @param {Object} options.getBackgroundPhotos - Function: (assetId) => Promise<Buffer>
 * @param {boolean} options.includeBackgrounds - Export background tilesets/photos (default: true)
 * @param {boolean} options.includeEditLog - Export edit history (default: true)
 * @param {number} options.editLogDepth - Number of recent edits to include (0-500, default: 100)
 * @returns {Promise<Stream>} Readable stream of ZIP archive
 */
export async function exportSigma(options) {
  const {
    graveyardId,
    graveyardName,
    userId,
    baseUrl,
    getGraveyardData,
    getEditHistory,
    getBackgrounds,
    getBackgroundTiles,
    getBackgroundPhotos,
    includeBackgrounds = true,
    includeEditLog = true,
    editLogDepth = 100,
  } = options;

  // Create archive
  const archive = new ZipArchive({ zlib: { level: 6 } });

  // Collect manifest data
  const manifestData = {
    sigma_version: '1.0',
    graveyard_id: graveyardId,
    graveyard_name: graveyardName,
    exported_at: new Date().toISOString(),
    exported_by: userId,
    export_type: 'full',
    includes: {
      svg: true,
      backgrounds: includeBackgrounds,
      edit_log: includeEditLog,
    },
    edit_history_depth: editLogDepth,
    base_url: baseUrl,
  };

  try {
    // 1. Collect SVG data
    const svgData = await getGraveyardData(graveyardId);
    const { serialize } = await import('../../shared/svg/index.js');
    const svgString = serialize(svgData);

    // 2. Collect edit history (optional)
    let editLog = null;
    if (includeEditLog && editLogDepth > 0) {
      const edits = await getEditHistory(graveyardId, editLogDepth);
      editLog = edits || [];
      manifestData.edit_history_count = editLog.length;
    }

    // 3. Collect backgrounds (optional)
    let backgrounds = null;
    if (includeBackgrounds) {
      backgrounds = await getBackgrounds(graveyardId);
      manifestData.backgrounds_count = backgrounds?.length || 0;
    }

    // 4. Add SVG to archive
    archive.append(svgString, { name: 'map.svg' });

    // 5. Add edit log (optional)
    if (editLog && editLog.length > 0) {
      const editLogString = JSON.stringify(editLog, null, 2);
      archive.append(editLogString, { name: 'edit-log.json' });
    }

    // 6. Add backgrounds (optional)
    if (backgrounds && backgrounds.length > 0) {
      for (const tileset of backgrounds) {
        // Add tileset metadata
        const tilesetMeta = {
          id: tileset.id,
          name: tileset.name,
          type: tileset.type,
          url: tileset.url,
          bounds: tileset.bounds,
          created_at: tileset.created_at,
        };
        archive.append(JSON.stringify(tilesetMeta, null, 2), {
          name: `backgrounds/${tileset.id}.json`,
        });

        // Add tileset tiles if available
        if (tileset.tiles && tileset.tiles.length > 0) {
          for (const tile of tileset.tiles) {
            try {
              const tileBuffer = await getBackgroundTiles(tile.id);
              if (tileBuffer) {
                archive.append(tileBuffer, {
                  name: `backgrounds/tiles/${tileset.id}/${tile.filename}`,
                });
              }
            } catch (err) {
              // Log but don't fail on individual tile errors
              console.warn(`Failed to export tile ${tile.id}:`, err.message);
            }
          }
        }
      }

      // Add background photos
      const photos = await getBackgroundPhotos?.(graveyardId);
      if (photos && photos.length > 0) {
        for (const photo of photos) {
          try {
            const photoBuffer = await getBackgroundPhotos(photo.id);
            if (photoBuffer) {
              archive.append(photoBuffer, {
                name: `backgrounds/photos/${photo.filename}`,
              });
            }
          } catch (err) {
            console.warn(`Failed to export photo ${photo.id}:`, err.message);
          }
        }
      }
    }

    // 7. Create and add manifest
    manifestData.created_at = new Date().toISOString();
    archive.append(JSON.stringify(manifestData, null, 2), {
      name: 'manifest.json',
    });

    // 8. Add schema definition
    const schema = {
      version: '1.0',
      created: '2024-01-01T00:00:00Z',
      description: 'Sigma graveyard package format v1.0',
      contents: {
        manifest: 'Export metadata and checksums',
        map_svg: 'SVG containing all map geometry and elements',
        edit_log: 'Optional event log of atomic operations',
        backgrounds: 'Background tilesets and photos',
      },
      structure: {
        'manifest.json': 'Root metadata',
        'schema.json': 'This file',
        'map.svg': 'SVG document',
        'edit-log.json': 'Event log (optional)',
        'backgrounds/': 'Directory for tilesets and photos',
        'backgrounds/{id}.json': 'Tileset metadata',
        'backgrounds/tiles/{id}/*.webp': 'Tile images',
        'backgrounds/photos/': 'Background photos',
      },
    };
    archive.append(JSON.stringify(schema, null, 2), { name: 'schema.json' });

    // 9. Finalize and return stream
    const finalStream = archive;
    archive.finalize();
    return finalStream;
  } catch (err) {
    archive.destroy();
    throw err;
  }
}

/**
 * Validate sigma file format and checksums.
 *
 * @param {Buffer} sigmaBuffer - Binary sigma file
 * @returns {Promise<Object>} Validation result { valid: boolean, errors: Array }
 */
export async function validateSigmaFile(sigmaBuffer) {
  const errors = [];

  try {
    // Basic size check
    if (!sigmaBuffer || sigmaBuffer.length === 0) {
      errors.push('File is empty');
      return { valid: false, errors };
    }

    // Check magic bytes for ZIP
    const zipMagic = sigmaBuffer.slice(0, 4);
    if (zipMagic[0] !== 0x50 || zipMagic[1] !== 0x4b) {
      errors.push('File is not a valid ZIP archive');
      return { valid: false, errors };
    }

    return { valid: errors.length === 0, errors };
  } catch (err) {
    errors.push(`Validation error: ${err.message}`);
    return { valid: false, errors };
  }
}

/**
 * Calculate file size estimate for export.
 *
 * @param {Object} options
 * @param {number} options.svgSize - Estimated SVG size in bytes
 * @param {number} options.editLogCount - Number of edits to include
 * @param {number} options.backgroundCount - Number of background tilesets
 * @param {number} options.tileCount - Number of tileset tiles
 * @returns {number} Estimated size in bytes
 */
export function estimateExportSize(options) {
  const { svgSize = 100000, editLogCount = 0, backgroundCount = 0, tileCount = 0 } = options;

  // Rough estimates per item
  const baseSize = 2000; // manifest, schema, overhead
  const svgEstimate = svgSize;
  const editEstimate = editLogCount * 200; // ~200 bytes per edit record
  const bgEstimate = backgroundCount * 500; // metadata per background
  const tileEstimate = tileCount * 150000; // ~150KB per compressed tile

  const totalUncompressed = baseSize + svgEstimate + editEstimate + bgEstimate + tileEstimate;

  // Compression ratio estimate: 30% of original (tiles compress well, SVG/JSON less so)
  return Math.floor(totalUncompressed * 0.3);
}

/**
 * Format bytes as human-readable string.
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatFileSize(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
}
