import { describe, expect, it } from 'vitest';
import { adler32, crc32, encodePng } from './png';

type Chunk = { type: string; data: Uint8Array; crc: number };

function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result && typeof reader.result !== 'string') {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('无法读取 PNG 数据。'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('无法读取 PNG 数据。'));
    reader.readAsArrayBuffer(blob);
  });
}

function parseChunks(bytes: Uint8Array): Chunk[] {
  const chunks: Chunk[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset < bytes.length) {
    const length = view.getUint32(offset);
    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const crc = view.getUint32(offset + 8 + length);
    chunks.push({ type, data, crc });
    offset += 12 + length;
  }
  return chunks;
}

function inflateStored(zlib: Uint8Array): Uint8Array {
  expect(zlib[0]).toBe(0x78);
  expect(zlib[1]).toBe(0x01);
  const parts: Uint8Array[] = [];
  let offset = 2;

  for (;;) {
    const header = zlib[offset]!;
    offset += 1;
    expect(header & 0b110).toBe(0);
    const length = zlib[offset]! | (zlib[offset + 1]! << 8);
    offset += 2;
    const inverse = zlib[offset]! | (zlib[offset + 1]! << 8);
    offset += 2;
    expect(length ^ 0xffff).toBe(inverse);
    parts.push(zlib.subarray(offset, offset + length));
    offset += length;
    if (header & 1) break;
  }

  expect(offset).toBe(zlib.length - 4);
  const view = new DataView(zlib.buffer, zlib.byteOffset, zlib.byteLength);
  const storedAdler = view.getUint32(zlib.length - 4);
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let position = 0;
  for (const part of parts) {
    output.set(part, position);
    position += part.length;
  }
  expect(storedAdler).toBe(adler32(output));
  return output;
}

describe('PNG encoder', () => {
  it('writes a valid RGBA PNG with chunk checksums and the expected pixels', async () => {
    const rgba = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128,
    ]);
    const blob = encodePng(2, 2, rgba);
    expect(blob.type).toBe('image/png');

    const bytes = await blobBytes(blob);
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const chunks = parseChunks(bytes);
    expect(chunks.map(({ type }) => type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    for (const chunk of chunks) {
      const typeBytes = new TextEncoder().encode(chunk.type);
      const payload = new Uint8Array(typeBytes.length + chunk.data.length);
      payload.set(typeBytes);
      payload.set(chunk.data, typeBytes.length);
      expect(crc32(payload)).toBe(chunk.crc);
    }
    expect(chunks[2]!.crc).toBe(0xae426082);

    const header = chunks[0]!.data;
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    expect(view.getUint32(0)).toBe(2);
    expect(view.getUint32(4)).toBe(2);
    expect(header[8]).toBe(8);
    expect(header[9]).toBe(6);
    expect(header[10]).toBe(0);
    expect(header[11]).toBe(0);
    expect(header[12]).toBe(0);

    const scanlines = inflateStored(chunks[1]!.data);
    expect(scanlines.length).toBe((2 * 4 + 1) * 2);
    expect(scanlines[0]).toBe(0);
    expect(scanlines[9]).toBe(0);
    expect(Array.from(scanlines.slice(1, 9))).toEqual(Array.from(rgba.slice(0, 8)));
    expect(Array.from(scanlines.slice(10, 18))).toEqual(Array.from(rgba.slice(8)));
  });

  it('splits large images across stored deflate blocks and rejects bad dimensions', async () => {
    const width = 100;
    const height = 175;
    const rgba = new Uint8Array(width * height * 4);
    for (let index = 0; index < rgba.length; index += 1) rgba[index] = index % 251;

    const blob = encodePng(width, height, rgba);
    const chunks = parseChunks(await blobBytes(blob));
    const scanlines = inflateStored(chunks[1]!.data);
    expect(scanlines.length).toBe((width * 4 + 1) * height);
    expect(scanlines[0]).toBe(0);
    expect(Array.from(scanlines.slice(1, 9))).toEqual(Array.from(rgba.slice(0, 8)));

    expect(() => encodePng(2, 2, new Uint8Array(15))).toThrow('像素数据');
    expect(() => encodePng(0, 2, new Uint8Array(0))).toThrow('尺寸');
    expect(() => encodePng(8193, 1, new Uint8Array(8193 * 4))).toThrow('尺寸');
  });
});
