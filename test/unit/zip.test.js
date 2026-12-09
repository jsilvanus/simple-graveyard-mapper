import assert from 'node:assert/strict';
import test from 'node:test';
import { readZip, writeZip, ZipError } from '../../src/server/storage/zip.js';

test('writeZip and readZip round-trip store and deflate entries with UTF-8 names', () => {
  const archive = writeZip([
    {
      name: 'manifest.json',
      data: JSON.stringify({ format: 'sigma-tileset', version: 1 }),
      compress: true,
    },
    {
      name: 'tiles/0_0_ä.png',
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
      compress: false,
    },
  ]);
  const entries = readZip(archive);
  assert.equal(entries.size, 2);
  assert.deepEqual(JSON.parse(entries.get('manifest.json').toString('utf8')), {
    format: 'sigma-tileset',
    version: 1,
  });
  assert.deepEqual(
    entries.get('tiles/0_0_ä.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
  );
});

test('readZip rejects corrupt CRC, invalid buffers, and limit violations', () => {
  assert.throws(() => readZip(Buffer.from('not a zip')), ZipError);

  const archive = writeZip([{ name: 'a.txt', data: 'hello world' }]);
  const corrupted = Buffer.from(archive);
  corrupted[corrupted.indexOf('hello world')] ^= 0xff;
  assert.throws(() => readZip(corrupted), /CRC mismatch/);

  const tooMany = writeZip([
    { name: '1.txt', data: '1' },
    { name: '2.txt', data: '2' },
    { name: '3.txt', data: '3' },
  ]);
  assert.throws(() => readZip(tooMany, { maxEntries: 2 }), /maximum of 2 entries/);
  assert.throws(() => readZip(archive, { maxEntryBytes: 4 }), /exceeds maximum size/);
});
