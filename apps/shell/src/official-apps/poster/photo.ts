import { MAX_PHOTO_DATA_URL, type PosterPhoto } from './poster';

export const MAX_PHOTO_FILE_BYTES = 12 * 1024 * 1024;
export const MAX_PHOTO_SOURCE_EDGE = 12000;
export const MAX_PHOTO_EDGE = 640;
export const ACCEPTED_PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

const acceptedTypes = new Set<string>(ACCEPTED_PHOTO_TYPES);
const READ_FAILURE = '无法读取这张图片，请换一张 PNG、JPEG 或 WebP 文件。';

export function photoFileProblem(file: Pick<File, 'type' | 'size'>): string | null {
  if (!file.size) return '图片文件为空，请重新选择。';
  if (!acceptedTypes.has(file.type)) return '仅支持 PNG、JPEG 或 WebP 图片。';
  if (file.size > MAX_PHOTO_FILE_BYTES) return '图片超过 12 MB，请压缩后再试。';
  return null;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error(READ_FAILURE));
    };
    reader.onerror = () => reject(new Error(READ_FAILURE));
    reader.readAsDataURL(file);
  });
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(READ_FAILURE));
    image.src = source;
  });
}

function encodeJpeg(
  image: HTMLImageElement,
  maxEdge: number,
  quality: number,
): { dataUrl: string; width: number; height: number } {
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器无法处理图片，请稍后重试。');

  // Flatten transparency so the JPEG never shows a black background.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) {
    throw new Error('无法压缩这张图片，请换一张重试。');
  }
  return { dataUrl, width, height };
}

/**
 * Reads, verifies and shrinks a local image so the full poster payload stays
 * inside the official app-state size limit. It never uploads the file.
 */
export async function loadPhoto(file: File): Promise<PosterPhoto> {
  const problem = photoFileProblem(file);
  if (problem) throw new Error(problem);

  const source = await readAsDataUrl(file);
  const image = await loadImage(source);
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;

  if (sourceWidth < 1 || sourceHeight < 1) throw new Error(READ_FAILURE);
  if (sourceWidth > MAX_PHOTO_SOURCE_EDGE || sourceHeight > MAX_PHOTO_SOURCE_EDGE) {
    throw new Error('图片尺寸过大，请缩小后再试。');
  }

  let encoded = encodeJpeg(image, MAX_PHOTO_EDGE, 0.82);
  if (encoded.dataUrl.length > MAX_PHOTO_DATA_URL) {
    encoded = encodeJpeg(image, 480, 0.65);
  }
  if (encoded.dataUrl.length > MAX_PHOTO_DATA_URL) {
    throw new Error('图片处理后仍然过大，请换一张更小的图片。');
  }

  return {
    dataUrl: encoded.dataUrl,
    width: encoded.width,
    height: encoded.height,
    name: file.name.slice(0, 80),
  };
}
