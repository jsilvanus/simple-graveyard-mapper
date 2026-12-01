import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const webRoot = resolve(repoRoot, 'src/web');

// The embed widget: one self-contained IIFE script, no hashing, no CSS file.
// It runs after the main build, which empties dist/; this build only adds
// dist/embed/ and must not empty it.
export default defineConfig({
  root: webRoot,
  publicDir: false,
  build: {
    outDir: resolve(repoRoot, 'dist/embed'),
    emptyOutDir: false,
    lib: {
      entry: resolve(webRoot, 'embed/main.js'),
      name: 'SigmaEmbed',
      formats: ['iife'],
      fileName: () => 'sigma-embed.js',
    },
  },
});
