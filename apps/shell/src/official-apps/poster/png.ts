const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_EDGE = 8192;
const DEFLATE_BLOCK = 0xffff;

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  crcTable[index] = value >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeUint32(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32(chunk, 0, data.length);
  for (let index = 0; index < 4; index += 1) {
    chunk[4 + index] = type.charCodeAt(index);
  }
  chunk.set(data, 8);
  writeUint32(chunk, 8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

/** Deflate stream made of stored (uncompressed) blocks, valid zlib for any reader. */
function storedZlib(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const blockCount = Math.max(1, Math.ceil(raw.length / DEFLATE_BLOCK));
  const output = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  output[0] = 0x78;
  output[1] = 0x01;
  let read = 0;
  let write = 2;

  while (read < raw.length) {
    const length = Math.min(DEFLATE_BLOCK, raw.length - read);
    const final = read + length >= raw.length;
    output[write] = final ? 1 : 0;
    output[write + 1] = length & 0xff;
    output[write + 2] = (length >>> 8) & 0xff;
    const inverse = ~length & 0xffff;
    output[write + 3] = inverse & 0xff;
    output[write + 4] = (inverse >>> 8) & 0xff;
    output.set(raw.subarray(read, read + length), write + 5);
    read += length;
    write += 5 + length;
  }

  writeUint32(output, write, adler32(raw));
  return output;
}

/**
 * Encodes RGBA pixels as a standards-compliant PNG. This is the deterministic
 * fallback when a browser canvas cannot provide its own PNG blob.
 */
export function encodePng(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Blob {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_EDGE ||
    height > MAX_EDGE
  ) {
    throw new Error('PNG 尺寸无效。');
  }
  if (rgba.length !== width * height * 4) {
    throw new Error('像素数据长度与尺寸不匹配。');
  }

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const target = row * (stride + 1);
    raw[target] = 0;
    raw.set(rgba.subarray(row * stride, (row + 1) * stride), target + 1);
  }

  const header = new Uint8Array(13);
  writeUint32(header, 0, width);
  writeUint32(header, 4, height);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  return new Blob(
    [
      PNG_SIGNATURE,
      pngChunk('IHDR', header),
      pngChunk('IDAT', storedZlib(raw)),
      pngChunk('IEND', new Uint8Array(0)),
    ],
    { type: 'image/png' },
  );
}
