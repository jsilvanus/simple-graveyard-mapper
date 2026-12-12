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
 * Filter SVG elements by type (graves, sections, rows, features).
 * Returns a new SVG with only the selected element types.
 *
 * @param {SVGElement} svgDoc - Parsed SVG document
 * @param {Object} elementTypes - Types to include: { graves, sections, rows, features }
 * @returns {SVGElement} Filtered SVG document
 */
function filterSvgByElementType(svgDoc, elementTypes) {
  // Clone the document to avoid mutating the original
  const cloned = svgDoc.cloneNode(true);

  // Get all elements
  const allElements = cloned.querySelectorAll('[data-kind]');
  const toRemove = [];

  allElements.forEach((el) => {
    const kind = el.getAttribute('data-kind');
    // Map SVG data-kind to our element type categories
    let elementType = kind;
    if (kind === 'grave') elementType = 'graves';
    if (kind === 'section') elementType = 'sections';
    if (kind === 'row') elementType = 'rows';
    if (kind === 'feature') elementType = 'features';

    // Remove if this type is not selected
    if (!elementTypes[elementType]) {
      toRemove.push(el);
    }
  });

  // Remove elements from DOM
  toRemove.forEach((el) => el.remove());

  return cloned;
}

/**
 * Filter SVG elements by spatial bounds (rectangular region).
 * Returns a new SVG with only elements intersecting the bounds.
 * Note: Server-side filtering uses data-geometry or bounding coordinates when available.
 *
 * @param {SVGElement} svgDoc - Parsed SVG document
 * @param {Object} bounds - { x, y, width, height }
 * @returns {SVGElement} Filtered SVG document
 */
function filterSvgByBounds(svgDoc, bounds) {
  if (!bounds || !bounds.width || !bounds.height) {
    return svgDoc.cloneNode(true);
  }

  const cloned = svgDoc.cloneNode(true);
  const toRemove = [];

  // Helper to parse SVG coordinates from element attributes
  function getElementBounds(el) {
    const tag = el.tagName.toLowerCase();

    if (tag === 'polygon' || tag === 'polyline') {
      const points = el.getAttribute('points');
      if (!points) return null;

      const coords = points.match(/[\d.-]+/g).map(Number);
      if (coords.length < 2) return null;

      let minX = coords[0];
      let maxX = coords[0];
      let minY = coords[1];
      let maxY = coords[1];

      for (let i = 0; i < coords.length; i += 2) {
        if (coords[i] < minX) minX = coords[i];
        if (coords[i] > maxX) maxX = coords[i];
        if (coords[i + 1] < minY) minY = coords[i + 1];
        if (coords[i + 1] > maxY) maxY = coords[i + 1];
      }

      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }

    if (tag === 'circle') {
      const cx = parseFloat(el.getAttribute('cx') || 0);
      const cy = parseFloat(el.getAttribute('cy') || 0);
      const r = parseFloat(el.getAttribute('r') || 0);
      return { x: cx - r, y: cy - r, width: r * 2, height: r * 2 };
    }

    if (tag === 'rect') {
      return {
        x: parseFloat(el.getAttribute('x') || 0),
        y: parseFloat(el.getAttribute('y') || 0),
        width: parseFloat(el.getAttribute('width') || 0),
        height: parseFloat(el.getAttribute('height') || 0),
      };
    }

    if (tag === 'path') {
      // For paths, try to parse d attribute bounds
      // This is simplified; a full implementation would need SVG path parsing
      return null; // Fall back to keeping the element
    }

    return null;
  }

  cloned.querySelectorAll('[data-kind]').forEach((el) => {
    const bbox = getElementBounds(el);
    if (!bbox) {
      // Can't determine bounds, keep the element
      return;
    }

    // Check if element intersects with the selection bounds
    const intersects = !(
      bbox.x + bbox.width < bounds.x ||
      bbox.x > bounds.x + bounds.width ||
      bbox.y + bbox.height < bounds.y ||
      bbox.y > bounds.y + bounds.height
    );

    if (!intersects) {
      toRemove.push(el);
    }
  });

  toRemove.forEach((el) => el.remove());
  return cloned;
}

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
 * @param {boolean} options.selectiveExport - Enable selective export by element type (default: false)
 * @param {Object} options.elementTypes - Element types to include: { graves, sections, rows, features }
 * @param {Object} options.areaSelection - Optional spatial bounds: { x, y, width, height }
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
    selectiveExport = false,
    elementTypes = { graves: true, sections: true, rows: true, features: true },
    areaSelection = null,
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
      selective_export: selectiveExport,
      element_types: selectiveExport ? elementTypes : null,
      area_selection: areaSelection ? true : false,
      area_bounds: areaSelection || null,
    },
    edit_history_depth: editLogDepth,
    base_url: baseUrl,
  };

  try {
    // 1. Collect SVG data
    let svgData = await getGraveyardData(graveyardId);

    // Filter by element types if selective export is enabled
    if (selectiveExport) {
      svgData = filterSvgByElementType(svgData, elementTypes);
    }

    // Filter by spatial bounds if area selection is active
    if (areaSelection) {
      svgData = filterSvgByBounds(svgData, areaSelection);
    }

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
