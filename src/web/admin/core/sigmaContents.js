// What a chosen .sigma file holds, read in the browser so the import dialog can say it
// before anything is uploaded. Only the ZIP directory and manifest.json are read.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const MAX_MANIFEST_BYTES = 1024 * 1024;

const view = async (blob, start, end) => new DataView(await blob.slice(start, end).arrayBuffer());

async function directory(blob) {
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = await view(blob, tailStart, blob.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== EOCD) at -= 1;
  if (at < 0) throw new Error('not a zip file');
  const size = tail.getUint32(at + 12, true);
  const offset = tail.getUint32(at + 16, true);
  const dir = await view(blob, offset, offset + size);
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let p = 0; p + 46 <= dir.byteLength && dir.getUint32(p, true) === CENTRAL;) {
    const nameLength = dir.getUint16(p + 28, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, p + 46, nameLength));
    entries.set(name.replace(/^\.\//, ''), {
      method: dir.getUint16(p + 10, true),
      packed: dir.getUint32(p + 20, true),
      unpacked: dir.getUint32(p + 24, true),
      offset: dir.getUint32(p + 42, true),
    });
    p += 46 + nameLength + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  return entries;
}

async function text(blob, entry) {
  const header = await view(blob, entry.offset, entry.offset + 30);
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = blob.slice(start, start + entry.packed);
  if (entry.method === 0) return data.text();
  const inflated = data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(inflated).text();
}

/**
 * @param {Blob} blob
 * @returns {Promise<{ vectors: boolean, background: boolean }>} both true when the file
 *   cannot be read here, so that the server says what is wrong with it
 */
export async function sigmaContents(blob) {
  try {
    const entries = await directory(blob);
    const manifest = entries.get('manifest.json');
    let background = false;
    if (manifest && manifest.unpacked <= MAX_MANIFEST_BYTES) {
      const { tiles } = JSON.parse(await text(blob, manifest));
      background = Array.isArray(tiles) && tiles.length > 0;
    }
    return { vectors: entries.has('map.svg'), background };
  } catch {
    return { vectors: true, background: true };
  }
}
