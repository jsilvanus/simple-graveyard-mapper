import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const webRoot = resolve(repoRoot, 'src/web');

// Three entry points, built as plain ES modules. base './' keeps asset URLs
// relative, so the app works under a path prefix. The embed entry is switched
// to an IIFE bundle in P5.
export default defineConfig({
  root: webRoot,
  base: './',
  build: {
    outDir: resolve(repoRoot, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        admin: resolve(webRoot, 'admin/index.html'),
        public: resolve(webRoot, 'public/index.html'),
        embed: resolve(webRoot, 'embed/index.html'),
      },
    },
  },
});
