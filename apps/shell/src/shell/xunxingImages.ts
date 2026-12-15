import type { ApiXunxingImage } from '../api/client';

export const XUNXING_IMAGE_TYPES = 'image/png,image/jpeg';
const MAX_IMAGES = 4;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const IMAGE_EXTENSIONS = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
]);

export type DraftImage = Omit<ApiXunxingImage, 'sha256' | 'purpose'> & {
  file: File;
  purpose: ApiXunxingImage['purpose'] | null;
};

export const IMAGE_PURPOSE_LABELS: Record<ApiXunxingImage['purpose'], string> = {
  reference: '模型读图',
  asset: '网页素材',
};

export function draftImageError(existing: DraftImage[], files: File[]): string {
  if (files.some((file) => !IMAGE_EXTENSIONS.has(file.type))) {
    return '请选择 PNG 或 JPEG 图片。';
  }
  if (existing.length + files.length > MAX_IMAGES) {
    return '每条消息最多添加 4 张图片。';
  }
  if (files.some((file) => !file.size || file.size > MAX_FILE_BYTES)) {
    return '每张图片须大于 0 且不超过 512 KiB。';
  }
  const total = [...existing.map(({ file }) => file), ...files].reduce(
    (sum, file) => sum + file.size,
    0,
  );
  if (total > MAX_TOTAL_BYTES) {
    return '每条消息的图片合计不能超过 1 MiB。';
  }
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== 'function') {
    return '请通过 HTTPS 或本机地址使用图片上传。';
  }
  return '';
}

export function createDraftImage(file: File, defaultPurpose: 'asset' | null): DraftImage {
  const extension = IMAGE_EXTENSIONS.get(file.type);
  const name = Array.from(file.name.replace(/[\u0000-\u001f\u007f/\\]/g, '').trim())
    .slice(0, 120)
    .join('');
  return {
    file,
    name: name || `截图.${extension}`,
    path: `xunxing-attachments/${crypto.randomUUID()}.${extension}`,
    purpose: defaultPurpose,
  };
}

export async function imageDigest(blob: Blob): Promise<string> {
  const bytes =
    typeof blob.arrayBuffer === 'function'
      ? await blob.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(blob);
        });
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
