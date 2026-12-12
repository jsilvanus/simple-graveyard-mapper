/**
 * Sigma file import engine for merging graveyard maps.
 * Supports three merge modes: fresh, additive, and conflict-aware.
 *
 * Merge Modes:
 * 1. Fresh Import: Replace existing map completely
 * 2. Additive Merge: Add only NEW elements from imported file
 * 3. Conflict-Aware: Detect conflicts when both sides modified same elements
 */

import unzipper from 'unzipper';
import { createHash } from 'crypto';

/**
 * Validate that an entry path does not contain path traversal sequences.
 * Prevents path traversal attacks (CVE-2024-50646, GHSA-2756-j7rr-9464).
 * Only allows relative paths without .. sequences.
 * @param {string} entryPath - Path from ZIP entry
 * @throws {Error} If path contains traversal attempts or is absolute
 */
function validateEntryPath(entryPath) {
  // Reject null bytes
  if (entryPath.includes('\0')) {
    throw new Error(`Invalid path (null byte): ${entryPath}`);
  }

  // Reject absolute paths
  if (entryPath.startsWith('/') || entryPath.startsWith('\\')) {
    throw new Error(`Invalid path (absolute): ${entryPath}`);
  }

  // Reject paths containing .. traversal sequences (before or after normalization)
  // Check both forward and backward slash variants
  const pathParts = entryPath.split(/[/\\]/);
  for (const part of pathParts) {
    if (part === '..' || part === '.' || part === '') {
      if (part === '..') {
        throw new Error(`Path traversal detected: ${entryPath}`);
      }
    }
  }

  return entryPath;
}

/**
 * Extract and validate sigma file contents.
 * @param {Buffer} sigmaBuffer - Contents of .sigma file
 * @returns {Promise<{manifest, schema, mapSvg, editLog, backgrounds}>}
 */
export async function extractSigmaFile(sigmaBuffer) {
  const contents = {
    manifest: null,
    schema: null,
    mapSvg: null,
    editLog: null,
    backgrounds: {},
  };

  return new Promise((resolve, reject) => {
    const stream = unzipper.Open.buffer(sigmaBuffer);

    stream
      .on('entry', (entry) => {
        try {
          // Validate entry path to prevent traversal attacks
          const name = validateEntryPath(entry.path);

          if (name === 'manifest.json') {
            entry
              .buffer()
              .then((buf) => {
                try {
                  contents.manifest = JSON.parse(buf.toString('utf-8'));
                } catch (e) {
                  reject(new Error(`Invalid manifest.json: ${e.message}`));
                }
              })
              .catch(reject);
          } else if (name === 'schema.json') {
            entry
              .buffer()
              .then((buf) => {
                try {
                  contents.schema = JSON.parse(buf.toString('utf-8'));
                } catch (e) {
                  reject(new Error(`Invalid schema.json: ${e.message}`));
                }
              })
              .catch(reject);
          } else if (name === 'map.svg') {
            entry
              .buffer()
              .then((buf) => {
                contents.mapSvg = buf.toString('utf-8');
              })
              .catch(reject);
          } else if (name === 'edit-log.json') {
            entry
              .buffer()
              .then((buf) => {
                try {
                  contents.editLog = JSON.parse(buf.toString('utf-8'));
                } catch (e) {
                  reject(new Error(`Invalid edit-log.json: ${e.message}`));
                }
              })
              .catch(reject);
          } else if (name.startsWith('backgrounds/')) {
            entry
              .buffer()
              .then((buf) => {
                contents.backgrounds[name] = buf;
              })
              .catch(reject);
          } else {
            entry.autodrain();
          }
        } catch (error) {
          entry.autodrain();
          reject(error);
        }
      })
      .on('end', () => {
        // Validate required fields
        if (!contents.manifest) throw new Error('Missing manifest.json');
        if (!contents.mapSvg) throw new Error('Missing map.svg');
        resolve(contents);
      })
      .on('error', reject);
  });
}

/**
 * Verify sigma file integrity using checksums.
 * @param {Object} manifest - Extracted manifest
 * @param {string} mapSvgContent - SVG content
 * @returns {boolean} True if checksums match
 */
function verifySigmaChecksum(manifest, mapSvgContent) {
  if (!manifest.checksums || !manifest.checksums.svg) return true; // Skip if not provided

  const hash = createHash('sha256');
  hash.update(mapSvgContent, 'utf-8');
  const computed = hash.digest('hex');

  return computed === manifest.checksums.svg;
}

/**
 * Fresh import: Replace entire map with imported SVG.
 * Simplest merge mode: complete replacement.
 *
 * @param {Object} options
 * @param {string} options.importedSvg - SVG content from .sigma file
 * @param {Object} options.importedManifest - Manifest from .sigma file
 * @param {Object} options.importedEditLog - Optional edit log from .sigma file
 * @returns {Promise<{type: 'fresh', svgResult, editLog}>}
 */
export async function performFreshImport(options) {
  const { importedSvg, importedManifest, importedEditLog } = options;

  // Verify checksum
  if (!verifySigmaChecksum(importedManifest, importedSvg)) {
    throw new Error('Sigma file integrity check failed: SVG checksum mismatch');
  }

  return {
    type: 'fresh',
    svgResult: importedSvg,
    editLog: importedEditLog || [],
    importedElements: countSvgElements(importedSvg),
  };
}

/**
 * Additive merge: Add only NEW elements from imported SVG.
 * Keeps all existing local elements, adds NEW ones from imported.
 * Only includes edits that touch NEW element IDs.
 *
 * @param {Object} options
 * @param {string} options.localSvg - Current map SVG
 * @param {string} options.importedSvg - Imported SVG
 * @param {Object} options.importedEditLog - Edits from .sigma file
 * @param {Function} options.parse - SVG parser (from shared/svg)
 * @param {Function} options.serialize - SVG serializer
 * @returns {Promise<{type: 'additive', svgResult, editLog, newElementIds}>}
 */
export async function performAdditiveImport(options) {
  const { localSvg, importedSvg, importedEditLog, parse, serialize } = options;

  // Parse both SVGs to compare
  const localDoc = parse(localSvg);
  const importedDoc = parse(importedSvg);

  // Get all element IDs
  const localIds = new Set();
  const importedIds = new Set();

  localDoc.querySelectorAll('[id]').forEach((el) => {
    localIds.add(el.getAttribute('id'));
  });

  importedDoc.querySelectorAll('[id]').forEach((el) => {
    importedIds.add(el.getAttribute('id'));
  });

  // Find NEW elements (in imported but not in local)
  const newElementIds = new Set();
  importedIds.forEach((id) => {
    if (!localIds.has(id)) {
      newElementIds.add(id);
    }
  });

  // Clone local SVG and add NEW elements
  const resultDoc = localDoc.cloneNode(true);

  // For each new element, find it in imported and add to result
  importedDoc.querySelectorAll('[id]').forEach((importedEl) => {
    const id = importedEl.getAttribute('id');
    if (newElementIds.has(id)) {
      const resultEl = resultDoc.querySelector(`[id="${id}"]`);
      if (!resultEl) {
        // Element doesn't exist in result, add it
        // Find parent layer and add element
        const importedParent = importedEl.parentElement;
        const layerName = importedParent?.getAttribute('data-layer');
        if (layerName) {
          const resultLayer = resultDoc.querySelector(`[data-layer="${layerName}"]`);
          if (resultLayer) {
            resultLayer.appendChild(importedEl.cloneNode(true));
          }
        }
      }
    }
  });

  // Filter edit log: only keep edits for NEW element IDs
  const filteredEditLog = (importedEditLog || []).filter((edit) => {
    return newElementIds.has(edit.element_id);
  });

  const resultSvg = serialize(resultDoc);

  return {
    type: 'additive',
    svgResult: resultSvg,
    editLog: filteredEditLog,
    newElementIds: Array.from(newElementIds),
    newElementCount: newElementIds.size,
  };
}

/**
 * Detect conflicts between local and imported versions.
 * Conflicts occur when same element ID was modified in both versions.
 *
 * @param {Object} options
 * @param {string} options.localSvg - Current map SVG
 * @param {string} options.importedSvg - Imported SVG
 * @param {Array} options.localEditLog - Local edits from database
 * @param {Array} options.importedEditLog - Imported edits from .sigma
 * @param {Function} options.computeDiff - From svgDiff.js
 * @returns {Promise<Array>} Array of conflicts with both versions
 */
export async function detectConflicts(options) {
  const { localSvg, importedSvg, localEditLog, importedEditLog, computeDiff } = options;

  const diffs = computeDiff(localSvg, importedSvg);
  const conflicts = [];

  // Group diffs by element ID
  const elementEdits = new Map();

  if (localEditLog) {
    localEditLog.forEach((edit) => {
      if (!elementEdits.has(edit.element_id)) {
        elementEdits.set(edit.element_id, { local: [], imported: [] });
      }
      elementEdits.get(edit.element_id).local.push(edit);
    });
  }

  if (importedEditLog) {
    importedEditLog.forEach((edit) => {
      if (!elementEdits.has(edit.element_id)) {
        elementEdits.set(edit.element_id, { local: [], imported: [] });
      }
      elementEdits.get(edit.element_id).imported.push(edit);
    });
  }

  // Find conflicts: elements with edits on both sides
  elementEdits.forEach((edits, elementId) => {
    if (edits.local.length > 0 && edits.imported.length > 0) {
      // Find the diffs for this element
      const elementDiff = diffs.find((d) => d.elementId === elementId);

      conflicts.push({
        element_id: elementId,
        element_type: extractElementType(elementId),
        local_edits: edits.local,
        imported_edits: edits.imported,
        diff: elementDiff,
        timestamps: {
          local_latest: edits.local[edits.local.length - 1]?.timestamp,
          imported_latest: edits.imported[edits.imported.length - 1]?.timestamp,
        },
      });
    }
  });

  return conflicts;
}

/**
 * Perform conflict-aware merge with detected conflicts.
 * Returns SVG with conflicts marked, requiring user resolution.
 *
 * @param {Object} options
 * @param {string} options.localSvg - Current map SVG
 * @param {string} options.importedSvg - Imported SVG
 * @param {Array} options.conflicts - Detected conflicts
 * @returns {Promise<{type: 'conflict-aware', conflicts, pendingResolution: true}>}
 */
export async function performConflictAwareMerge(options) {
  const { conflicts } = options;

  if (conflicts.length === 0) {
    // No conflicts, can proceed with additive merge
    return {
      type: 'conflict-aware',
      conflicts: [],
      canAutoResolve: true,
    };
  }

  // Return conflicts for user resolution
  return {
    type: 'conflict-aware',
    conflicts,
    pendingResolution: true,
    canAutoResolve: false,
  };
}

/**
 * Apply conflict resolution (after user chooses keep_local/take_imported/manual).
 * Updates SVG and edit log based on resolution.
 *
 * @param {Object} options
 * @param {string} options.localSvg - Current map SVG
 * @param {string} options.importedSvg - Imported SVG
 * @param {Array} options.resolutions - Array of {conflict_id, resolution, manual_edit}
 * @param {Function} options.parse - SVG parser
 * @param {Function} options.serialize - SVG serializer
 * @returns {Promise<{svgResult, appliedResolutions}>}
 */
export async function applyConflictResolutions(options) {
  const { localSvg, importedSvg, resolutions, parse, serialize } = options;

  const localDoc = parse(localSvg);
  const importedDoc = parse(importedSvg);
  const resultDoc = localDoc.cloneNode(true);

  const appliedResolutions = [];

  resolutions.forEach((res) => {
    const { element_id, resolution, manual_edit } = res;

    if (resolution === 'keep_local') {
      // Keep local version, do nothing
      appliedResolutions.push({ element_id, applied: 'keep_local' });
    } else if (resolution === 'take_imported') {
      // Replace with imported version
      const resultEl = resultDoc.querySelector(`[id="${element_id}"]`);
      const importedEl = importedDoc.querySelector(`[id="${element_id}"]`);

      if (resultEl && importedEl) {
        // Replace attributes and content
        const attrs = importedEl.attributes;
        for (let i = 0; i < attrs.length; i++) {
          resultEl.setAttribute(attrs[i].name, attrs[i].value);
        }
        resultEl.innerHTML = importedEl.innerHTML;
        appliedResolutions.push({ element_id, applied: 'take_imported' });
      }
    } else if (resolution === 'manual' && manual_edit) {
      // Apply manual edit
      const resultEl = resultDoc.querySelector(`[id="${element_id}"]`);
      if (resultEl) {
        // Apply manual_edit attributes/properties
        Object.entries(manual_edit).forEach(([key, value]) => {
          if (key.startsWith('attr:')) {
            const attrName = key.substring(5);
            resultEl.setAttribute(attrName, value);
          }
        });
        appliedResolutions.push({ element_id, applied: 'manual' });
      }
    }
  });

  const resultSvg = serialize(resultDoc);

  return {
    svgResult: resultSvg,
    appliedResolutions,
  };
}

/**
 * Count elements with data-kind attribute in SVG.
 * @param {string} svgContent - SVG content
 * @returns {number} Count of elements
 */
function countSvgElements(svgContent) {
  const match = svgContent.match(/data-kind/g);
  return match ? match.length : 0;
}

/**
 * Extract element type from element ID.
 * Example: 'grave-123' → 'grave'
 * @param {string} elementId - Element ID
 * @returns {string} Element type
 */
function extractElementType(elementId) {
  if (!elementId) return 'unknown';
  const parts = elementId.split('-');
  return parts[0] || 'unknown';
}

/**
 * Main import function: orchestrates the entire import process.
 *
 * @param {Object} options - Import options
 * @param {Buffer} options.sigmaBuffer - Raw .sigma file buffer
 * @param {string} options.mergeMode - 'fresh' | 'additive' | 'conflict-aware'
 * @param {string} options.localSvg - Current map SVG
 * @param {Array} options.localEditLog - Current edit log from database
 * @param {Function} options.parse - SVG parser
 * @param {Function} options.serialize - SVG serializer
 * @param {Function} options.computeDiff - Diff computation function
 * @returns {Promise<{type, svgResult, editLog, conflicts?, newElements?}>}
 */
export async function importSigma(options) {
  const { sigmaBuffer, mergeMode, localSvg, localEditLog, parse, serialize, computeDiff } = options;

  // Extract and validate sigma file
  const {
    manifest,
    mapSvg: importedSvg,
    editLog: importedEditLog,
  } = await extractSigmaFile(sigmaBuffer);

  // Route to appropriate merge mode
  if (mergeMode === 'fresh') {
    return performFreshImport({
      importedSvg,
      importedManifest: manifest,
      importedEditLog,
    });
  }

  if (mergeMode === 'additive') {
    return performAdditiveImport({
      localSvg,
      importedSvg,
      importedEditLog,
      parse,
      serialize,
    });
  }

  if (mergeMode === 'conflict-aware') {
    // Detect conflicts first
    const conflicts = await detectConflicts({
      localSvg,
      importedSvg,
      localEditLog,
      importedEditLog,
      computeDiff,
    });

    if (conflicts.length === 0) {
      // No conflicts, proceed with additive merge
      return performAdditiveImport({
        localSvg,
        importedSvg,
        importedEditLog,
        parse,
        serialize,
      });
    }

    // Return conflicts for resolution
    return performConflictAwareMerge({
      localSvg,
      importedSvg,
      conflicts,
    });
  }

  throw new Error(`Unknown merge mode: ${mergeMode}`);
}
