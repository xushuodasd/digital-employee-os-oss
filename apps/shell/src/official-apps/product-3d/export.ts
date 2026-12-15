export type AnimationFormat = {
  mimeType: string;
  extension: 'webm' | 'mp4';
};

export function safeFileTitle(title: string) {
  const cleaned = title
    .trim()
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .slice(0, 60);
  return cleaned || '未命名场景';
}

export function stillFileName(title: string) {
  return `3D静帧-${safeFileTitle(title)}.png`;
}

export function animationFileName(title: string, extension: AnimationFormat['extension']) {
  return `3D动画-${safeFileTitle(title)}.${extension}`;
}

/**
 * Picks a container that the current MediaRecorder can actually write from a
 * canvas stream. Unsupported browsers keep the still-image export and receive
 * an explicit message instead of a broken animation file.
 */
export function pickAnimationFormat(): AnimationFormat | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  const candidates: ReadonlyArray<AnimationFormat> = [
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
    { mimeType: 'video/mp4', extension: 'mp4' },
  ];
  return candidates.find((format) => MediaRecorder.isTypeSupported(format.mimeType)) ?? null;
}
