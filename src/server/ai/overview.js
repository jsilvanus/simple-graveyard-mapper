/**
 * The overview of a mapping run: the whole section shrunk to one small picture, with the
 * area of each image outlined and numbered. Digits are drawn as strokes, so the picture
 * needs no font on the server.
 */
import sharp from 'sharp';
import { renderCrop } from './crops.js';

/** Longest side of the overview. Under 768 px no known model shrinks it. */
export const OVERVIEW_PX = 760;

/** Segments of a seven-segment digit in a 4 x 8 box. */
const SEGMENTS = ['M0 0H4', 'M4 0V4', 'M4 4V8', 'M0 8H4', 'M0 4V8', 'M0 0V4', 'M0 4H4'];
const DIGITS = [
  '012345',
  '12',
  '01346',
  '01236',
  '1256',
  '02356',
  '023456',
  '012',
  '0123456',
  '012356',
];

/** One number centred on (x, y), as SVG paths. */
function numberPath(n, x, y, unit) {
  const digits = String(n).split('');
  const left = x - ((digits.length * 6 - 2) * unit) / 2;
  return digits
    .map((digit, i) => {
      const d = [...DIGITS[Number(digit)]].map((s) => SEGMENTS[Number(s)]).join('');
      return `<path transform="translate(${left + i * 6 * unit} ${y - 4 * unit}) scale(${unit})" d="${d}"/>`;
    })
    .join('');
}

/**
 * The part of each image that is its own: neighbours share their overlap half and half,
 * so the parts tile the area without covering each other.
 *
 * @param {{ x: number, y: number, width: number, height: number }[]} crops
 */
export function ownParts(crops) {
  const axis = (start, size) => {
    const starts = [...new Set(crops.map((c) => c[start]))].sort((a, b) => a - b);
    const length = crops[0][size];
    return new Map(
      starts.map((s, i) => [
        s,
        [
          i === 0 ? s : (starts[i - 1] + length + s) / 2,
          i === starts.length - 1 ? s + length : (s + length + starts[i + 1]) / 2,
        ],
      ]),
    );
  };
  const xs = axis('x', 'width');
  const ys = axis('y', 'height');
  return crops.map((c) => {
    const [x0, x1] = xs.get(c.x);
    const [y0, y1] = ys.get(c.y);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  });
}

/**
 * @param {{
 *   source: object, rect: { x: number, y: number, width: number, height: number },
 *   clip?: [number, number][][], crops: { x: number, y: number, width: number, height: number }[],
 *   storage: object }} input
 * @returns {Promise<{ png: Buffer, gray: Buffer, width: number, height: number }>}
 */
export async function renderOverview({ source, rect, clip, crops, storage }) {
  const area = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  const full = await renderCrop({ source, crop: area, clip, storage });
  const scale = Math.min(1, OVERVIEW_PX / Math.max(area.width, area.height));
  const width = Math.max(1, Math.round(area.width * scale));
  const height = Math.max(1, Math.round(area.height * scale));
  const unit = 2.5;
  const marks = ownParts(crops)
    .map((part, n) => {
      const x = (part.x - area.x) * scale;
      const y = (part.y - area.y) * scale;
      const w = part.width * scale;
      const h = part.height * scale;
      const digits = String(n).length * 6 * unit;
      return (
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="black" stroke-width="2"/>` +
        `<rect x="${x + (w - digits) / 2 - 3}" y="${y + h / 2 - 13}" width="${digits + 6}" height="26" fill="white" stroke="black"/>` +
        `<g fill="none" stroke="black" stroke-width="1.2">${numberPath(n, x + w / 2, y + h / 2, unit)}</g>`
      );
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${marks}</svg>`;
  // Thin lines turn pale when shrunk this far, so they are darkened again.
  const base = await sharp(full.gray, {
    raw: { width: area.width, height: area.height, channels: 1 },
  })
    .resize(width, height, { fit: 'fill' })
    .linear(1.6, -153)
    .toColourspace('b-w')
    .raw()
    .toBuffer();
  const gray = await sharp(base, { raw: { width, height, channels: 1 } })
    .composite([{ input: Buffer.from(svg) }])
    .greyscale()
    .toColourspace('b-w')
    .raw()
    .toBuffer();
  const png = await sharp(gray, { raw: { width, height, channels: 1 } })
    .toColourspace('b-w')
    .png()
    .toBuffer();
  return { png, gray, width, height };
}
