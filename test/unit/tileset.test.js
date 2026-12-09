import assert from 'node:assert/strict';
import test from 'node:test';
import { storeTileset } from '../../src/server/maps/assets.js';
import { writeZip } from '../../src/server/storage/zip.js';

// Valid 1x1 PNG (67 bytes)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function makeFakeClient() {
  let seq = 0;
  return {
    async query(sql) {
      seq += 1;
      if (sql.includes('INSERT INTO assets')) {
        return {
          rows: [
            {
              id: `00000000-0000-0000-0000-${String(seq).padStart(12, '0')}`,
              kind: 'tile',
              mime: 'image/png',
              bytes: TINY_PNG.length,
              sha256: 'a'.repeat(64),
              width: 1,
              height: 1,
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO background_tilesets')) {
        return {
          rows: [
            {
              id: '99999999-9999-9999-9999-999999999999',
              name: 'Test Tileset',
              width: 2,
              height: 1,
              manifest: {
                format: 'sigma-tileset',
                version: 1,
                name: 'Test Tileset',
                width: 2,
                height: 1,
                tiles: [],
              },
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
}

test('storeTileset unpacks .sigma archive, validates manifest and tiles, and stores assets', async () => {
  const sigmaBuf = writeZip([
    {
      name: 'manifest.json',
      data: JSON.stringify({
        format: 'sigma-tileset',
        version: 1,
        name: 'Test Tileset',
        width: 2,
        height: 1,
        tiles: [
          { x: 0, y: 0, width: 1, height: 1, file: 'tiles/0_0.png' },
          { x: 1, y: 0, width: 1, height: 1, file: 'tiles/0_1.png' },
        ],
      }),
    },
    { name: 'tiles/0_0.png', data: TINY_PNG },
    { name: 'tiles/0_1.png', data: TINY_PNG },
  ]);

  const storedKeys = [];
  const storage = {
    async put(key) {
      storedKeys.push(key);
    },
  };

  const { tileset } = await storeTileset(makeFakeClient(), {
    tenantId: 't1',
    graveyardId: 'g1',
    userSub: 'u1',
    buffer: sigmaBuf,
    storage,
  });

  assert.equal(tileset.id, '99999999-9999-9999-9999-999999999999');
  assert.equal(storedKeys.length, 2);
});

test('storeTileset rejects missing manifest, path traversal, and non-image tiles', async () => {
  const storage = { async put() {} };
  const client = makeFakeClient();

  const noManifest = writeZip([{ name: 'tiles/0_0.png', data: TINY_PNG }]);
  await assert.rejects(
    () =>
      storeTileset(client, {
        tenantId: 't1',
        graveyardId: 'g1',
        userSub: 'u1',
        buffer: noManifest,
        storage,
      }),
    /manifest\.json/,
  );

  const traversal = writeZip([
    {
      name: 'manifest.json',
      data: JSON.stringify({
        format: 'sigma-tileset',
        version: 1,
        width: 1,
        height: 1,
        tiles: [{ x: 0, y: 0, width: 1, height: 1, file: '../evil.png' }],
      }),
    },
  ]);
  await assert.rejects(
    () =>
      storeTileset(client, {
        tenantId: 't1',
        graveyardId: 'g1',
        userSub: 'u1',
        buffer: traversal,
        storage,
      }),
    /Invalid manifest/,
  );

  const badTile = writeZip([
    {
      name: 'manifest.json',
      data: JSON.stringify({
        format: 'sigma-tileset',
        version: 1,
        width: 1,
        height: 1,
        tiles: [{ x: 0, y: 0, width: 1, height: 1, file: 'tiles/0_0.png' }],
      }),
    },
    { name: 'tiles/0_0.png', data: Buffer.from('not an image') },
  ]);
  await assert.rejects(
    () =>
      storeTileset(client, {
        tenantId: 't1',
        graveyardId: 'g1',
        userSub: 'u1',
        buffer: badTile,
        storage,
      }),
    /Only PNG, JPEG and WebP/,
  );
});
