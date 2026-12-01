import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createLocalStorage } from '../../../src/server/storage/local.js';
import { StorageError } from '../../../src/server/storage/index.js';

describe('local storage driver', () => {
  /** @type {string} */
  let dir;
  /** @type {ReturnType<typeof createLocalStorage>} */
  let storage;

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sigma-local-'));
    storage = createLocalStorage({ dir });
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('round-trips bytes and content type, then deletes', async () => {
    const body = Buffer.from('hello assets');
    await storage.put('t1/g1/abc', body, 'image/png');

    const got = await storage.get('t1/g1/abc');
    assert.deepEqual(got, { body, mime: 'image/png', bytes: body.length });
    assert.deepEqual(await storage.head('t1/g1/abc'), { mime: 'image/png', bytes: body.length });

    await storage.delete('t1/g1/abc');
    assert.equal(await storage.get('t1/g1/abc'), null);
    assert.equal(await storage.head('t1/g1/abc'), null);
  });

  it('returns null for an unknown key', async () => {
    assert.equal(await storage.get('nothing/here'), null);
  });

  it('refuses path traversal and absolute keys', async () => {
    for (const key of ['../escape', 'a/../../escape', '/etc/passwd', 'a//b', '']) {
      await assert.rejects(storage.put(key, Buffer.from('x'), 'image/png'), StorageError, key);
      await assert.rejects(storage.get(key), StorageError, key);
    }
  });

  it('refuses a key that would collide with a content-type sidecar', async () => {
    await assert.rejects(storage.put('x.mime', Buffer.from('x'), 'image/png'), StorageError);
  });

  it('writes inside the root only', async () => {
    await storage.put('inside/file', Buffer.from('ok'), 'image/webp');
    const text = await readFile(path.join(dir, 'inside', 'file'), 'utf8');
    assert.equal(text, 'ok');
    // A plain file outside the root stays untouched.
    await writeFile(path.join(dir, '..', `sigma-outside-${process.pid}`), 'x').catch(() => {});
    await rm(path.join(dir, '..', `sigma-outside-${process.pid}`), { force: true });
  });
});
