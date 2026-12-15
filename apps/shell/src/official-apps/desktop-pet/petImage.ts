import {
  ALLOWED_SOURCE_TYPES,
  MAX_ASSET_BYTES,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_NAME,
  MIN_ASSET_SIDE,
  dataUrlByteLength,
  type PetAsset,
  type PetSourceType,
} from './pet';

const MAX_SOURCE_SIDE = 4096;
const MAX_ASPECT_RATIO = 4;
const OUTPUT_SIDES = [512, 384, 256] as const;
const OUTPUT_QUALITIES = [0.9, 0.76, 0.62] as const;

export class PetImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PetImageError';
  }
}

/** Fast checks before any pixels are decoded. */
export function validateSelectedFile(file: { type: string; size: number }): string | null {
  if (!(ALLOWED_SOURCE_TYPES as readonly string[]).includes(file.type)) {
    return '仅支持 PNG、JPEG 或 WebP 图片，请重新选择。';
  }
  if (!file.size) return '这张图片是空文件，请重新选择。';
  if (file.size > MAX_SOURCE_BYTES) {
    return `原图不能超过 ${MAX_SOURCE_BYTES / 1024 / 1024} MiB，请先压缩或换一张图片。`;
  }
  return null;
}

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
};

function imageElement(file: File): Promise<DecodedImage> {
  if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return Promise.reject(new PetImageError('此浏览器无法读取本地图片，请更换浏览器。'));
  }
  const url = URL.createObjectURL(file);
  return new Promise<DecodedImage>((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) {
        URL.revokeObjectURL(url);
        reject(new PetImageError('图片没有可用的画面，请换一张。'));
        return;
      }
      resolve({
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        release: () => URL.revokeObjectURL(url),
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new PetImageError('无法解码这张图片，请换一张 PNG、JPEG 或 WebP 图片。'));
    };
    image.src = url;
  });
}

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // Some browsers refuse createImageBitmap for a valid file; retry with <img>.
    }
  }
  return imageElement(file);
}

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/webp', quality);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new PetImageError('图片编码失败，请重试。'));
    reader.onerror = () => reject(new PetImageError('图片编码失败，请重试。'));
    reader.readAsDataURL(blob);
  });
}

function sourceName(file: File) {
  const name = file.name.trim();
  return (name || '未命名图片').slice(0, MAX_SOURCE_NAME);
}

/**
 * Decodes the user's file locally, scales it down and re-encodes it as WebP so
 * the persisted copy stays at or below 128 KiB. The original file is never
 * uploaded or modified.
 */
export async function preparePetImage(file: File): Promise<PetAsset> {
  const problem = validateSelectedFile(file);
  if (problem) throw new PetImageError(problem);
  if (typeof document === 'undefined') {
    throw new PetImageError('当前环境无法处理本地图片。');
  }

  const decoded = await decodeImage(file);
  try {
    const { width, height } = decoded;
    if (width < MIN_ASSET_SIDE || height < MIN_ASSET_SIDE) {
      throw new PetImageError(`图片太小，宽和高都至少需要 ${MIN_ASSET_SIDE} 像素。`);
    }
    if (width > MAX_SOURCE_SIDE || height > MAX_SOURCE_SIDE) {
      throw new PetImageError(`图片尺寸过大，宽和高不能超过 ${MAX_SOURCE_SIDE} 像素。`);
    }
    if (Math.max(width, height) / Math.min(width, height) > MAX_ASPECT_RATIO) {
      throw new PetImageError('图片比例过于狭长，请选择接近方形的图片。');
    }

    const canvas = document.createElement('canvas');
    if (typeof canvas.toBlob !== 'function') {
      throw new PetImageError('此浏览器无法压缩图片，请更换浏览器。');
    }
    const context = canvas.getContext('2d');
    if (!context) {
      throw new PetImageError('此浏览器无法压缩图片，请更换浏览器。');
    }

    for (const maxSide of OUTPUT_SIDES) {
      const ratio = Math.min(1, maxSide / Math.max(width, height));
      const outputWidth = Math.max(MIN_ASSET_SIDE, Math.round(width * ratio));
      const outputHeight = Math.max(MIN_ASSET_SIDE, Math.round(height * ratio));
      canvas.width = outputWidth;
      canvas.height = outputHeight;
      context.clearRect(0, 0, outputWidth, outputHeight);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(decoded.source, 0, 0, outputWidth, outputHeight);

      for (const quality of OUTPUT_QUALITIES) {
        const blob = await canvasBlob(canvas, quality);
        if (!blob || !blob.size || blob.size > MAX_ASSET_BYTES) continue;
        if (blob.type !== 'image/webp') {
          throw new PetImageError('此浏览器无法输出 WebP 图片，请更换浏览器。');
        }
        const dataUrl = await blobToDataUrl(blob);
        if (dataUrlByteLength(dataUrl) !== blob.size) {
          throw new PetImageError('图片编码结果不完整，请重试。');
        }
        const source: PetAsset['source'] = {
          name: sourceName(file),
          type: file.type as PetSourceType,
          size: file.size,
        };
        return {
          dataUrl,
          mime: 'image/webp',
          width: outputWidth,
          height: outputHeight,
          bytes: blob.size,
          source,
        };
      }
    }

    throw new PetImageError('图片压缩后仍超过 128 KiB，请换一张更简单或更小的图片。');
  } finally {
    decoded.release();
  }
}
