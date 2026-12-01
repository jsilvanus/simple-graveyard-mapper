/**
 * Reads the type and pixel size of PNG, JPEG and WebP images from their
 * headers. Detection uses magic bytes only; the file name and the client's
 * MIME type are never consulted. No image library is involved.
 */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/**
 * @typedef {{ mime: 'image/png' | 'image/jpeg' | 'image/webp', width: number, height: number }} ImageInfo
 */

/**
 * @param {Buffer} buf
 * @returns {ImageInfo | null} null when the bytes are not a supported image
 */
export function detectImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (PNG_SIGNATURE.every((byte, i) => buf[i] === byte)) return png(buf);
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return jpeg(buf);
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return webp(buf);
  }
  return null;
}

/** @returns {ImageInfo | null} */
function sized(mime, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < 1 || height < 1) return null;
  return { mime, width, height };
}

/** @param {Buffer} buf */
function png(buf) {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return sized('image/png', buf.readUInt32BE(16), buf.readUInt32BE(20));
}

/** @param {Buffer} buf */
function jpeg(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    // Skip fill bytes before a marker.
    let j = i + 1;
    while (j < buf.length && buf[j] === 0xff) j++;
    if (j >= buf.length) return null;
    const marker = buf[j];
    i = j + 1;
    // Markers without a length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd8) continue;
    // End of image or start of scan before any frame header: no size to read.
    if (marker === 0xd9 || marker === 0xda) return null;
    if (i + 2 > buf.length) return null;
    const segmentLength = buf.readUInt16BE(i);
    if (SOF_MARKERS.has(marker)) {
      if (i + 7 > buf.length) return null;
      return sized('image/jpeg', buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 3));
    }
    i += segmentLength;
  }
  return null;
}

/** @param {Buffer} buf */
function webp(buf) {
  if (buf.length < 25) return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    if (buf.length < 30) return null;
    // Extended header: canvas size stored as 24-bit little-endian, minus one.
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return sized('image/webp', width, height);
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const b0 = buf[21];
    const b1 = buf[22];
    const b2 = buf[23];
    const b3 = buf[24];
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    return sized('image/webp', width, height);
  }
  if (chunk === 'VP8 ') {
    // Lossy keyframe: start code 9d 01 2a, then 14-bit width and height.
    if (buf.length < 30) return null;
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return sized('image/webp', width, height);
  }
  return null;
}
