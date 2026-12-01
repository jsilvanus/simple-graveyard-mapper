import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const webRoot = resolve(repoRoot, 'src/web');

// Browser bundles, built as ES modules. base './' keeps asset URLs relative,
// so the app works under a path prefix. build.manifest writes
// dist/.vite/manifest.json, which the server reads to name the public bundle.
// The embed widget is a separate IIFE build (vite.embed.config.js).
export default defineConfig({
  root: webRoot,
  base: './',
  // src/web/public is a page source folder, not Vite's static assets folder.
  publicDir: false,
  build: {
    outDir: resolve(repoRoot, 'dist'),
    emptyOutDir: true,
    manifest: true,
    rollupOptions: {
      input: {
        admin: resolve(webRoot, 'admin/index.html'),
        public: resolve(webRoot, 'public/main.js'),
      },
    },
  },
});
