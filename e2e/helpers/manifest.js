import { readFileSync } from 'node:fs';

const MANIFEST_PATH = new URL('../../dist/.vite/manifest.json', import.meta.url);

/**
 * The Vite build manifest. Specs run after the web server's build step, so
 * it exists.
 * @returns {Record<string, { file: string, css?: string[] }>}
 */
export function readBuildManifest() {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
}
