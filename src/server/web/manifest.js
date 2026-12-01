import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Reads the Vite build manifest (dist/.vite/manifest.json). It maps each
 * entry module (for example "public/main.js") to its hashed output file and
 * the CSS it imports. The server uses it to reference the right bundle names.
 *
 * @typedef {{ file: string, css: string[], isEntry?: boolean, src?: string }} ManifestEntry
 */

/** @type {Map<string, Record<string, ManifestEntry>>} */
const cache = new Map();

/**
 * @param {string} distDir absolute path of the build output
 * @returns {Record<string, ManifestEntry> | null} null when the build has not run
 */
export function readViteManifest(distDir) {
  if (cache.has(distDir)) return cache.get(distDir) ?? null;
  let parsed = null;
  try {
    const text = readFileSync(join(distDir, '.vite', 'manifest.json'), 'utf8');
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  cache.set(distDir, parsed);
  return parsed;
}

/**
 * The hashed file and CSS of one entry module.
 *
 * @param {Record<string, ManifestEntry> | null} manifest
 * @param {string} key entry module, relative to src/web (for example "public/main.js")
 * @returns {{ file: string, css: string[] } | null}
 */
export function entryAssets(manifest, key) {
  const entry = manifest?.[key];
  if (!entry || typeof entry.file !== 'string') return null;
  return { file: entry.file, css: Array.isArray(entry.css) ? entry.css : [] };
}
