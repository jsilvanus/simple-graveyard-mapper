import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertKey } from './keys.js';

/**
 * Local-disk driver. Each object is a file under `dir`; its content type sits
 * in a sidecar file `<key>.mime`. Writes go to a temporary file first, then
 * rename, so a reader never sees a half-written object.
 *
 * @param {{ dir: string }} options
 */
export function createLocalStorage({ dir }) {
  const root = path.resolve(dir);

  /** @param {string} key */
  function fileFor(key) {
    const full = path.resolve(root, assertKey(key));
    if (!full.startsWith(root + path.sep)) {
      throw new TypeError('resolved storage path escapes the storage root');
    }
    return full;
  }

  return {
    /**
     * @param {string} key
     * @param {Buffer} buffer
     * @param {string} mime
     */
    async put(key, buffer, mime) {
      const file = fileFor(key);
      await mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      await writeFile(temp, buffer);
      await writeFile(`${file}.mime`, mime, 'utf8');
      await rename(temp, file);
    },

    /**
     * @param {string} key
     * @returns {Promise<{ body: Buffer, mime: string, bytes: number } | null>}
     */
    async get(key) {
      const file = fileFor(key);
      try {
        const body = await readFile(file);
        const mime = await readFile(`${file}.mime`, 'utf8').catch(() => 'application/octet-stream');
        return { body, mime, bytes: body.length };
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },

    /**
     * @param {string} key
     * @returns {Promise<{ mime: string, bytes: number } | null>}
     */
    async head(key) {
      const file = fileFor(key);
      try {
        const info = await stat(file);
        const mime = await readFile(`${file}.mime`, 'utf8').catch(() => 'application/octet-stream');
        return { mime, bytes: info.size };
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },

    /** @param {string} key */
    async delete(key) {
      const file = fileFor(key);
      await rm(file, { force: true });
      await rm(`${file}.mime`, { force: true });
    },
  };
}
