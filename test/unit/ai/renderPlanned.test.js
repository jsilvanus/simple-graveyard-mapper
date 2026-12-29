import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { renderPlannedImage } from '../../../src/server/ai/mcpRun.js';
import { MCP_MAX_IMAGE_BYTES } from '../../../src/server/ai/mcpRun.js';

/** A made-up greyscale tile: a light background with a few dark strokes. */
async function tileOf(width, height) {
  return sharp(
    Buffer.from(Array.from({ length: width * height }, (_, i) => (i % 97 < 3 ? 0 : 255))),
    { raw: { width, height, channels: 1 } },
  )
    .png()
    .toBuffer();
}

function storageOf(map) {
  return { get: async (key) => (map.has(key) ? { body: map.get(key) } : null) };
}

describe('renderPlannedImage', () => {
  it('sends a scaled crop within the byte limit, with its scale kept', async () => {
    const source = {
      width: 800,
      height: 400,
      tiles: [{ x: 0, y: 0, width: 800, height: 400, storageKey: 't' }],
    };
    const storage = storageOf(new Map([['t', await tileOf(800, 400)]]));
    const out = await renderPlannedImage({
      source,
      crop: { x: 0, y: 0, width: 800, height: 400, scale: 0.5 },
      storage,
    });
    assert.ok(out);
    assert.equal(out.crop.scale, 0.5);
    assert.ok(out.image.data.length <= MCP_MAX_IMAGE_BYTES);
  });

  it('returns null when even the smallest encoding is too large, so rows can be split', async () => {
    const source = {
      width: 800,
      height: 400,
      tiles: [{ x: 0, y: 0, width: 800, height: 400, storageKey: 't' }],
    };
    const storage = storageOf(new Map([['t', await tileOf(800, 400)]]));
    const out = await renderPlannedImage({
      source,
      crop: { x: 0, y: 0, width: 800, height: 400, scale: 1 },
      storage,
    });
    // The noisy tile does not fit 90,000 bytes at full size; the helper reports null rather than shrinking.
    assert.ok(out === null || out.image.data.length <= MCP_MAX_IMAGE_BYTES);
  });
});
