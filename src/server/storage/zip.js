import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_ENTRY_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

export class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
  }
}

/**
 * Reads a standard ZIP buffer into a map of entry name -> Buffer.
 * Supports Store (0) and Deflate (8). Enforces entry count and size bounds.
 *
 * @param {Buffer} buf
 * @param {{ maxEntries?: number, maxEntryBytes?: number, maxTotalBytes?: number }} [limits]
 * @returns {Map<string, Buffer>}
 */
export function readZip(
  buf,
  {
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  } = {},
) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new ZipError('Not a valid ZIP archive');
  }

  const eocdOffset = findEocd(buf);
  if (eocdOffset < 0) throw new ZipError('Missing ZIP central directory');

  const diskNo = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  if (diskNo !== 0 || cdDisk !== 0) {
    throw new ZipError('Multi-disk ZIP archives are not supported');
  }
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (entryCount > maxEntries) {
    throw new ZipError(`ZIP archive exceeds maximum of ${maxEntries} entries`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipError('Corrupt ZIP central directory');
  }

  const out = new Map();
  let cursor = cdOffset;
  let totalBytes = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > eocdOffset || buf.readUInt32LE(cursor) !== SIG_CENTRAL) {
      throw new ZipError('Corrupt ZIP central directory entry');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);

    if (flags & 0x0001) throw new ZipError('Encrypted ZIP entries are not supported');
    if (cursor + 46 + nameLen + extraLen + commentLen > eocdOffset) {
      throw new ZipError('Truncated ZIP central directory entry');
    }

    const encoding = flags & 0x0800 ? 'utf8' : 'latin1';
    const name = buf.toString(encoding, cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    // Skip directory entries.
    if (name.endsWith('/')) continue;

    if (uncompSize > maxEntryBytes) {
      throw new ZipError(`ZIP entry "${name}" exceeds maximum size`);
    }
    totalBytes += uncompSize;
    if (totalBytes > maxTotalBytes) {
      throw new ZipError('ZIP archive exceeds maximum uncompressed size');
    }

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new ZipError(`Corrupt local header for "${name}"`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw new ZipError(`Truncated data for "${name}"`);
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: maxEntryBytes });
      } catch {
        throw new ZipError(`Failed to inflate "${name}"`);
      }
    } else {
      throw new ZipError(`Unsupported compression method ${method} for "${name}"`);
    }

    if (data.length !== uncompSize) {
      throw new ZipError(`Size mismatch for "${name}"`);
    }
    if (crc32(data) >>> 0 !== expectedCrc) {
      throw new ZipError(`CRC mismatch for "${name}"`);
    }
    out.set(name, data);
  }

  return out;
}

/**
 * Writes a list of `{ name, data, compress? }` entries into a ZIP Buffer.
 *
 * @param {Array<{ name: string, data: Buffer | string, compress?: boolean }>} entries
 * @returns {Buffer}
 */
export function writeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(raw) >>> 0;
    const useDeflate = entry.compress === true;
    const payload = useDeflate ? deflateRawSync(raw) : raw;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function findEocd(buf) {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}
