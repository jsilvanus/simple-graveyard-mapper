import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectImage } from '../../../src/server/storage/images.js';

function png(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return Buffer.concat([sig, ihdr]);
}

function jpeg(width, height) {
  // SOI, APP0 (skipped), then SOF0 with precision 8.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(2 + 2 + 6 + 3);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(11, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}

function riff(chunk, payload) {
  const header = Buffer.alloc(20);
  header.write('RIFF', 0, 'ascii');
  header.write('WEBP', 8, 'ascii');
  header.write(chunk, 12, 'ascii');
  header.writeUInt32LE(payload.length, 16);
  return Buffer.concat([header, payload]);
}

function webpLossless(width, height) {
  const data = Buffer.alloc(5);
  data[0] = 0x2f;
  const w = width - 1;
  const h = height - 1;
  data[1] = w & 0xff;
  data[2] = ((w >> 8) & 0x3f) | ((h & 0x03) << 6);
  data[3] = (h >> 2) & 0xff;
  data[4] = (h >> 10) & 0x0f;
  return riff('VP8L', data);
}

function webpLossy(width, height) {
  const data = Buffer.alloc(10);
  data[3] = 0x9d;
  data[4] = 0x01;
  data[5] = 0x2a;
  data.writeUInt16LE(width, 6);
  data.writeUInt16LE(height, 8);
  return riff('VP8 ', data);
}

function webpExtended(width, height) {
  const data = Buffer.alloc(10);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  return riff('VP8X', data);
}

describe('image header reader', () => {
  it('reads PNG size from the IHDR chunk', () => {
    assert.deepEqual(detectImage(png(640, 480)), { mime: 'image/png', width: 640, height: 480 });
  });

  it('reads JPEG size from the SOF segment', () => {
    assert.deepEqual(detectImage(jpeg(1200, 800)), {
      mime: 'image/jpeg',
      width: 1200,
      height: 800,
    });
  });

  it('reads lossy WebP size', () => {
    assert.deepEqual(detectImage(webpLossy(300, 200)), {
      mime: 'image/webp',
      width: 300,
      height: 200,
    });
  });

  it('reads lossless WebP size', () => {
    assert.deepEqual(detectImage(webpLossless(100, 50)), {
      mime: 'image/webp',
      width: 100,
      height: 50,
    });
  });

  it('reads extended WebP canvas size', () => {
    assert.deepEqual(detectImage(webpExtended(4000, 3000)), {
      mime: 'image/webp',
      width: 4000,
      height: 3000,
    });
  });

  it('refuses garbage, empty input and truncated headers', () => {
    assert.equal(detectImage(Buffer.alloc(0)), null);
    assert.equal(detectImage(Buffer.from('not an image at all, just text')), null);
    assert.equal(detectImage(png(10, 10).subarray(0, 20)), null);
    assert.equal(detectImage(jpeg(10, 10).subarray(0, 12)), null);
    assert.equal(detectImage(null), null);
  });

  it('refuses SVG and HTML, whatever their name or claimed type', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    const html = Buffer.from('<!doctype html><html><body>hi</body></html>');
    assert.equal(detectImage(svg), null);
    assert.equal(detectImage(html), null);
  });

  it('refuses a PNG signature followed by the wrong chunk', () => {
    const bad = png(10, 10);
    bad.write('IEND', 12, 'ascii');
    assert.equal(detectImage(bad), null);
  });
});
