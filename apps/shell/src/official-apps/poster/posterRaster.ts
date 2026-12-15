import { encodePng } from './png';

function loadSvg(markup: string): Promise<HTMLImageElement> {
  const source = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(source);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法渲染海报，请重试。'));
    };
    image.src = url;
  });
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

/**
 * Draws the poster SVG onto a local canvas. The browser's PNG encoder is used
 * when available; otherwise the validated in-repo encoder writes the bytes.
 * No network or uploading is involved.
 */
export async function rasterizePoster(
  markup: string,
  width: number,
  height: number,
): Promise<Blob> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('海报尺寸无效。');
  }

  const image = await loadSvg(markup);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器无法创建画布，请重试。');

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  const png = await canvasPng(canvas);
  if (png) return png;

  let pixels: ImageData;
  try {
    pixels = context.getImageData(0, 0, width, height);
  } catch {
    throw new Error('无法读取画布内容，请重试。');
  }
  return encodePng(
    width,
    height,
    new Uint8Array(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength),
  );
}
