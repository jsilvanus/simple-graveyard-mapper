import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import {
  createTileCache,
  imageTokens,
  isBlank,
  planCrops,
  renderCrop,
} from '../../../src/server/ai/crops.js';

/** Greyscale PNG of a w x h image whose pixels come from fn(x, y). */
async function grayPng(w, h, fn) {
  const raw = Buffer.alloc(w * h, 255);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) raw[y * w + x] = fn(x, y);
  return sharp(raw, { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer();
}

/** Storage stub that serves files from a map of key to buffer. */
function storageOf(files) {
  return {
    async get(key) {
      return files.has(key) ? { body: files.get(key) } : null;
    },
  };
}

/** Every pixel of every crop is covered by some crop, and each crop lies inside the rect. */
function covers(rect, crops) {
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      const hit = crops.some(
        (c) => x >= c.x && x < c.x + c.width && y >= c.y && y < c.y + c.height,
      );
      if (!hit) return false;
    }
  }
  return crops.every(
    (c) =>
      c.x >= rect.x &&
      c.y >= rect.y &&
      c.x + c.width <= rect.x + rect.width &&
      c.y + c.height <= rect.y + rect.height,
  );
}

describe('planCrops', () => {
  it('gives one crop for a rectangle no larger than the crop size', () => {
    const crops = planCrops(
      { x: 10, y: 20, width: 1400, height: 900 },
      { cropPx: 1400, overlapPx: 350 },
    );
    assert.deepEqual(crops, [{ x: 10, y: 20, width: 1400, height: 900 }]);
  });

  it('covers the rectangle exactly with overlapping neighbours', () => {
    const rect = { x: 0, y: 0, width: 3000, height: 2100 };
    const crops = planCrops(rect, { cropPx: 1400, overlapPx: 350 });
    assert.ok(covers(rect, crops));
    assert.ok(crops.every((c) => c.width <= 1400 && c.height <= 1400));
    const xs = [...new Set(crops.map((c) => c.x))].sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 1) {
      assert.ok(xs[i - 1] + 1400 - xs[i] >= 350, 'neighbours overlap by at least the overlap');
    }
    assert.equal(xs.at(-1) + 1400, 3000, 'the last crop ends at the edge');
  });

  it('keeps every number an integer', () => {
    const crops = planCrops(
      { x: 3, y: 7, width: 2501, height: 1999 },
      { cropPx: 1000, overlapPx: 200 },
    );
    for (const c of crops) for (const v of Object.values(c)) assert.ok(Number.isInteger(v));
    assert.ok(covers({ x: 3, y: 7, width: 2501, height: 1999 }, crops));
  });

  it('rejects an overlap that is not smaller than the crop', () => {
    assert.throws(() =>
      planCrops({ x: 0, y: 0, width: 10, height: 10 }, { cropPx: 10, overlapPx: 10 }),
    );
  });
});

describe('imageTokens', () => {
  it('counts 28 by 28 patches, rounding up', () => {
    assert.equal(imageTokens(1400, 1400), 50 * 50);
    assert.equal(imageTokens(29, 28), 2 * 1);
  });
});

describe('isBlank', () => {
  it('is blank when under 0.2 % of pixels are dark', () => {
    const page = Buffer.alloc(10000, 255);
    page.fill(0, 0, 19);
    assert.equal(isBlank(page), true);
    page.fill(0, 0, 30);
    assert.equal(isBlank(page), false);
  });
});

describe('renderCrop', () => {
  it('sends a scaled crop at width * scale and height * scale', async () => {
    const tile = await grayPng(100, 50, (x, y) => (x < 50 && y < 25 ? 0 : 255));
    const source = {
      width: 100,
      height: 50,
      tiles: [{ x: 0, y: 0, width: 100, height: 50, storageKey: 't' }],
    };
    const storage = storageOf(new Map([['t', tile]]));
    const result = await renderCrop({
      source,
      crop: { x: 0, y: 0, width: 100, height: 50, scale: 0.5 },
      storage,
    });
    assert.equal(result.width, 50);
    assert.equal(result.height, 25);
    assert.equal(result.scale, 0.5);
    assert.equal(result.gray.length, 50 * 25);
    assert.equal(result.blank, false);
  });

  it('draws a mark on the right pixel across a tile border', async () => {
    const left = await grayPng(100, 50, () => 255);
    const right = await grayPng(100, 50, (x, y) =>
      x >= 3 && x <= 7 && y >= 8 && y <= 12 ? 0 : 255,
    );
    const source = {
      width: 200,
      height: 50,
      tiles: [
        { x: 0, y: 0, width: 100, height: 50, storageKey: 'left' },
        { x: 100, y: 0, width: 100, height: 50, storageKey: 'right' },
      ],
    };
    const storage = storageOf(
      new Map([
        ['left', left],
        ['right', right],
      ]),
    );
    const { gray, width, height, blank, png } = await renderCrop({
      source,
      crop: { x: 50, y: 0, width: 100, height: 50 },
      storage,
    });
    assert.equal(width, 100);
    assert.equal(height, 50);
    assert.equal(blank, false);
    assert.equal(gray[10 * 100 + 55], 0, 'the mark is at global x 105 = crop x 55');
    assert.equal(gray[10 * 100 + 58], 255, 'just outside the block is white');
    const decoded = await sharp(png).metadata();
    assert.equal(png[25], 0, 'greyscale PNG (colour type 0)');
    assert.equal(decoded.channels, 1);
    assert.equal(decoded.exif, undefined);
  });

  it('leaves white where no tile is in the manifest, and reports the crop as blank', async () => {
    const source = { width: 100, height: 50, tiles: [] };
    const result = await renderCrop({
      source,
      crop: { x: 0, y: 0, width: 100, height: 50 },
      storage: storageOf(new Map()),
    });
    assert.equal(result.blank, true);
    assert.ok(result.gray.every((v) => v === 255));
  });

  it('refuses a crop whose tile has a stored key, when the file is not in storage', async () => {
    const source = {
      width: 100,
      height: 50,
      tiles: [{ x: 0, y: 0, width: 100, height: 50, storageKey: 'gone' }],
    };
    await assert.rejects(
      renderCrop({
        source,
        crop: { x: 0, y: 0, width: 100, height: 50 },
        storage: storageOf(new Map()),
      }),
      (err) => err.code === 'background_missing' && !String(err.message).includes('gone'),
    );
  });

  it('refuses a crop that meets a tile with no storage key, and not one that misses it', async () => {
    const source = {
      width: 200,
      height: 50,
      tiles: [
        { x: 0, y: 0, width: 100, height: 50, storageKey: null },
        { x: 100, y: 0, width: 100, height: 50, storageKey: 'right' },
      ],
    };
    const right = await grayPng(100, 50, () => 0);
    const storage = storageOf(new Map([['right', right]]));
    await assert.rejects(
      renderCrop({ source, crop: { x: 50, y: 0, width: 100, height: 50 }, storage }),
      { code: 'background_missing' },
    );
    const outside = await renderCrop({
      source,
      crop: { x: 100, y: 0, width: 100, height: 50 },
      storage,
    });
    assert.equal(outside.blank, false);
  });

  it('refuses the crop when the file of a second tile is missing, after the first was read', async () => {
    const left = await grayPng(100, 50, () => 0);
    const source = {
      width: 200,
      height: 50,
      tiles: [
        { x: 0, y: 0, width: 100, height: 50, storageKey: 'left' },
        { x: 100, y: 0, width: 100, height: 50, storageKey: 'gone' },
      ],
    };
    await assert.rejects(
      renderCrop({
        source,
        crop: { x: 0, y: 0, width: 200, height: 50 },
        storage: storageOf(new Map([['left', left]])),
      }),
      { code: 'background_missing' },
    );
  });

  it('decodes a tile once when neighbouring crops share it', async () => {
    const tile = await grayPng(100, 50, () => 0);
    let reads = 0;
    const storage = {
      async get(key) {
        reads += 1;
        return key === 'tile' ? { body: tile } : null;
      },
    };
    const source = {
      width: 100,
      height: 50,
      tiles: [{ x: 0, y: 0, width: 100, height: 50, storageKey: 'tile' }],
    };
    const cache = createTileCache();
    await renderCrop({
      source,
      crop: { x: 0, y: 0, width: 50, height: 50 },
      storage,
      tiles: cache,
    });
    await renderCrop({
      source,
      crop: { x: 50, y: 0, width: 50, height: 50 },
      storage,
      tiles: cache,
    });
    assert.equal(reads, 1);
  });

  it('keeps the tile cache under its byte bound', () => {
    const cache = createTileCache({ maxBytes: 100 });
    cache.set('a', { data: Buffer.alloc(60), width: 60, height: 1 });
    cache.set('b', { data: Buffer.alloc(60), width: 60, height: 1 });
    assert.equal(cache.size, 1);
    assert.equal(cache.get('a'), undefined);
    assert.ok(cache.get('b'));
  });
});
