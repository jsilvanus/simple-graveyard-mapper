import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { CLIP_MARGIN_PX, planCrops, renderCrop } from '../../../src/server/ai/crops.js';
import { ownParts } from '../../../src/server/ai/overview.js';
import {
  cropMeetsSection,
  encodeCropImage,
  MCP_MAX_IMAGE_BYTES,
  mcpCropSize,
  sectionArea,
} from '../../../src/server/ai/mcpRun.js';
import { MCP_INSTRUCTIONS } from '../../../src/server/ai/mcpInstructions.js';

/** A rendered crop, as renderCrop gives it. */
async function rendered(gray, width, height) {
  const png = await sharp(gray, { raw: { width, height, channels: 1 } })
    .toColourspace('b-w')
    .png()
    .toBuffer();
  return { png, gray, width, height };
}

/** A client that answers the two queries of sectionArea: the working copy and the asset. */
function fakeClient(svg, { width, height }) {
  return {
    query: async (sql) =>
      sql.includes('map_working_copies')
        ? { rows: [{ svg }] }
        : { rows: [{ storage_key: 'k', width, height }] },
  };
}

const svg = (sections, placement = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" data-sigma-schema="1">
  <g data-layer="background" data-asset="a1" ${placement}/>
  <g data-layer="sections">${sections}</g>
</svg>`;
const section = (id, label, points) =>
  `<polygon id="${id}" data-kind="section" data-section="${label}" points="${points}"/>`;

describe('mapping run over MCP', () => {
  it('turns a section into background pixels with offset, scale and clamping', async () => {
    const map = svg(
      section('s1', 'A', '110,60 310,60 310,260 110,260'),
      'data-dx="10" data-dy="10" data-scale="2"',
    );
    const area = await sectionArea(fakeClient(map, { width: 120, height: 500 }), {
      graveyardId: 'g',
      section: 'A',
    });
    assert.deepEqual(area.rect, { x: 50, y: 25, width: 70, height: 100 });
    assert.deepEqual(area.source, { kind: 'asset', id: 'a1' });
  });

  it('takes the box around all polygons with one label', async () => {
    const map = svg(
      section('s1', 'A', '0,0 10,0 10,10') + section('s2', 'A', '200,300 210,300 210,310'),
    );
    const area = await sectionArea(fakeClient(map, { width: 1000, height: 1000 }), {
      graveyardId: 'g',
      section: 'A',
    });
    assert.deepEqual(area.rect, { x: 0, y: 0, width: 210, height: 310 });
  });

  it('uses 640 px crops, or the server size when smaller', () => {
    assert.deepEqual(mcpCropSize({ cropPx: 1400, cropOverlapPx: 500 }), {
      cropPx: 640,
      cropOverlapPx: 220,
    });
    assert.deepEqual(mcpCropSize({ cropPx: 500, cropOverlapPx: 100 }), {
      cropPx: 500,
      cropOverlapPx: 100,
    });
  });

  it('gives the outlines of the section in background pixels', async () => {
    const map = svg(
      section('s1', 'A', '110,60 310,60 310,260'),
      'data-dx="10" data-dy="10" data-scale="2"',
    );
    const area = await sectionArea(fakeClient(map, { width: 500, height: 500 }), {
      graveyardId: 'g',
      section: 'A',
    });
    assert.deepEqual(area.clip, [
      [
        [50, 25],
        [150, 25],
        [150, 125],
      ],
    ]);
  });

  it('leaves out images that show nothing of the section', () => {
    const triangle = [
      [
        [0, 0],
        [1000, 0],
        [0, 1000],
      ],
    ];
    const at = (x, y) => cropMeetsSection({ x, y, width: 200, height: 200 }, triangle);
    assert.ok(at(0, 0));
    assert.ok(at(520, 520), 'the margin around the border counts');
    assert.ok(!at(700, 700));
  });

  it('whitens what is outside the section, beyond the margin', async () => {
    const png = await sharp(Buffer.alloc(400 * 100), {
      raw: { width: 400, height: 100, channels: 1 },
    })
      .png()
      .toBuffer();
    const source = {
      width: 400,
      height: 100,
      tiles: [{ x: 0, y: 0, width: 400, height: 100, storageKey: 'k' }],
    };
    const { gray } = await renderCrop({
      source,
      crop: { x: 0, y: 0, width: 400, height: 100 },
      clip: [
        [
          [0, 0],
          [100, 0],
          [100, 100],
          [0, 100],
        ],
      ],
      storage: { get: async () => ({ body: png }) },
    });
    assert.equal(gray[50 * 400 + 50], 0);
    assert.equal(gray[50 * 400 + 100 + CLIP_MARGIN_PX - 5], 0);
    assert.equal(gray[50 * 400 + 100 + CLIP_MARGIN_PX + 5], 255);
  });

  it('numbers parts that tile the area without covering each other', () => {
    const crops = planCrops(
      { x: 100, y: 0, width: 1500, height: 600 },
      { cropPx: 640, overlapPx: 220 },
    );
    const parts = ownParts(crops);
    assert.equal(parts.length, 4);
    assert.equal(parts[0].x, 100);
    assert.equal(parts.at(-1).x + parts.at(-1).width, 1600);
    for (let i = 1; i < parts.length; i += 1) {
      assert.equal(parts[i].x, parts[i - 1].x + parts[i - 1].width);
    }
  });

  it('keeps a small PNG, and fits a noisy image under the limit at its own size', async () => {
    const plain = await encodeCropImage(await rendered(Buffer.alloc(200 * 200, 255), 200, 200));
    assert.equal(plain.mimeType, 'image/png');

    // Smooth enough for WebP to get it under the limit, too noisy for PNG.
    const size = 1092;
    const noise = randomBytes(size * size);
    for (let i = 0; i < noise.length; i += 1) noise[i] = 200 + (noise[i] % 24);
    const noisy = await rendered(noise, size, size);
    assert.ok(noisy.png.length > MCP_MAX_IMAGE_BYTES);
    const out = await encodeCropImage(noisy);
    assert.equal(out.mimeType, 'image/webp');
    assert.ok(out.data.length <= MCP_MAX_IMAGE_BYTES);
    const meta = await sharp(out.data).metadata();
    assert.deepEqual([meta.width, meta.height, meta.format], [size, size, 'webp']);

    assert.equal(await encodeCropImage(noisy, 100), null);
  });

  it('has instructions that need no file, shell or key', () => {
    assert.doesNotMatch(MCP_INSTRUCTIONS, /curl|sgm_|\/api\/agent|Pillow|ImageMagick|enlarge/);
    assert.match(MCP_INSTRUCTIONS, /No file, shell/);
  });
});
