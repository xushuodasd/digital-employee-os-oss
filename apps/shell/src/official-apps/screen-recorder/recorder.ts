export const SETTINGS_VERSION = 1;
export const MAX_NAME = 60;
export const DEFAULT_NAME = '画板录屏';

export type CaptureFormat = 'auto' | 'webm' | 'mp4';
export const CAPTURE_FORMATS: readonly CaptureFormat[] = ['auto', 'webm', 'mp4'];

export type RecorderSettings = {
  version: typeof SETTINGS_VERSION;
  name: string;
  format: CaptureFormat;
  audio: boolean;
};

export const DEFAULT_SETTINGS: RecorderSettings = {
  version: SETTINGS_VERSION,
  name: DEFAULT_NAME,
  format: 'auto',
  audio: false,
};

export const FORMAT_LABELS: Record<CaptureFormat, string> = {
  auto: '自动选择',
  webm: 'WebM',
  mp4: 'MP4',
};

export const FORMAT_HINTS: Record<CaptureFormat, string> = {
  auto: '优先 WebM，浏览器不支持时尝试 MP4',
  webm: '兼容 Chrome、Edge 与 Firefox',
  mp4: '仅部分浏览器支持，失败时可改回自动',
};

export type CaptureSupport = 'ready' | 'unsupported' | 'insecure';

export type CaptureIssue = {
  title: string;
  message: string;
  retry: boolean;
};

export type RecordingFormatInfo = {
  mimeType: string;
  extension: 'webm' | 'mp4';
};

export type CaptureSource = {
  label: string;
  surface: string;
};

const WEBM_MIME_TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
] as const;

const MP4_MIME_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
] as const;

const MIME_CANDIDATES: Record<Exclude<CaptureFormat, 'auto'>, readonly string[]> = {
  webm: WEBM_MIME_TYPES,
  mp4: MP4_MIME_TYPES,
};

const AUTO_MIME_TYPES = [...WEBM_MIME_TYPES, ...MP4_MIME_TYPES];

const SURFACE_LABELS: Record<string, string> = {
  monitor: '整个屏幕',
  window: '应用窗口',
  browser: '浏览器标签页',
  application: '应用程序',
};

function isCaptureFormat(value: unknown): value is CaptureFormat {
  return value === 'auto' || value === 'webm' || value === 'mp4';
}

export function reviewSettings(draft: RecorderSettings): {
  settings: RecorderSettings;
  errors: { name?: string; format?: string };
  valid: boolean;
} {
  const name = draft.name.trim();
  const errors: { name?: string; format?: string } = {};
  if (!name) {
    errors.name = '请输入录像名称。';
  } else if (name.length > MAX_NAME) {
    errors.name = `录像名称不能超过 ${MAX_NAME} 个字符。`;
  }
  if (!isCaptureFormat(draft.format)) errors.format = '请选择受支持的录制格式。';
  return {
    settings: {
      version: SETTINGS_VERSION,
      name,
      format: isCaptureFormat(draft.format) ? draft.format : 'auto',
      audio: draft.audio === true,
    },
    errors,
    valid: Object.keys(errors).length === 0,
  };
}

/**
 * Bounds the only payload this app persists: capture preferences. Recorded
 * media never enters application state, so an oversized or hostile blob cannot
 * reach the shared user-state endpoint.
 */
export function decodeSettings(data: Record<string, unknown>): RecorderSettings {
  if (!Object.keys(data).length) return { ...DEFAULT_SETTINGS };
  const { version, name, format, audio } = data;
  if (
    version !== SETTINGS_VERSION ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > MAX_NAME ||
    !isCaptureFormat(format) ||
    typeof audio !== 'boolean'
  ) {
    throw new Error('无法读取此版本的录屏设置，请重新加载。');
  }
  return { version: SETTINGS_VERSION, name: name.trim(), format, audio };
}

export function chooseMimeType(
  format: CaptureFormat,
  isSupported: (mimeType: string) => boolean,
): RecordingFormatInfo | null {
  const candidates = format === 'auto' ? AUTO_MIME_TYPES : MIME_CANDIDATES[format];
  const mimeType = candidates.find((candidate) => isSupported(candidate));
  if (!mimeType) return null;
  return { mimeType, extension: mimeType.startsWith('video/mp4') ? 'mp4' : 'webm' };
}

export function extensionForMime(mimeType: string, fallback: 'webm' | 'mp4'): 'webm' | 'mp4' {
  if (mimeType.includes('video/mp4')) return 'mp4';
  if (mimeType.includes('video/webm')) return 'webm';
  return fallback;
}

export function mediaRecorderPauseSupported(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.prototype.pause === 'function'
  );
}

function isTrustworthyHost(): boolean {
  if (typeof location === 'undefined') return true;
  const { protocol, hostname } = location;
  return (
    protocol === 'https:' ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

export function captureSupport(): CaptureSupport {
  // getDisplayMedia is only exposed in secure contexts. localhost is a
  // trustworthy origin even over HTTP, so it must not be blocked here.
  if (typeof window !== 'undefined' && window.isSecureContext === false && !isTrustworthyHost()) {
    return 'insecure';
  }
  if (typeof MediaRecorder === 'undefined') return 'unsupported';
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.mediaDevices?.getDisplayMedia !== 'function'
  ) {
    return 'unsupported';
  }
  return 'ready';
}

export function supportIssue(support: Exclude<CaptureSupport, 'ready'>): CaptureIssue {
  return support === 'insecure'
    ? {
        title: '需要安全上下文',
        message: '屏幕共享只能在 HTTPS 或 localhost 页面中使用。请更换打开方式后重试。',
        retry: false,
      }
    : {
        title: '当前浏览器不支持屏幕录制',
        message: '请使用最新版 Chrome 或 Edge 桌面版打开七曜 OS。',
        retry: false,
      };
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    const name = (error as { name?: unknown }).name;
    return typeof name === 'string' ? name : '';
  }
  return '';
}

export function captureIssue(error: unknown): CaptureIssue {
  switch (errorName(error)) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return {
        title: '未获得屏幕共享权限',
        message:
          '请在浏览器提示中选择屏幕或窗口并允许共享。如果此前的请求被阻止，请在地址栏的网站设置中允许屏幕共享后重试。',
        retry: true,
      };
    case 'NotFoundError':
      return {
        title: '没有可共享的画面',
        message: '浏览器没有找到可共享的屏幕或窗口，请打开要录制的内容后重试。',
        retry: true,
      };
    case 'NotReadableError':
      return {
        title: '无法读取所选画面',
        message: '所选内容可能被其他应用占用或受系统保护，请选择其他屏幕或窗口后重试。',
        retry: true,
      };
    case 'SecurityError':
      return {
        title: '浏览器阻止了屏幕共享',
        message: '屏幕共享需要安全上下文或页面授权，请通过 HTTPS 或 localhost 打开七曜 OS 后重试。',
        retry: true,
      };
    case 'AbortError':
      return {
        title: '屏幕共享已取消',
        message: '共享在开始前被取消，录像没有生成。你可以重新开始录制。',
        retry: true,
      };
    case 'NotSupportedError':
      return {
        title: '当前浏览器不支持此录制方式',
        message: '请使用最新版 Chrome 或 Edge，并确认系统允许屏幕录制。',
        retry: false,
      };
    default:
      return {
        title: '无法开始录制',
        message: '屏幕共享没有成功开始，请重新选择屏幕或窗口后再试。',
        retry: true,
      };
  }
}

export function describeSource(track: MediaStreamTrack | undefined): CaptureSource {
  const label = track?.label.trim() || '已选择的共享内容';
  const settings = track?.getSettings() as
    (MediaTrackSettings & { displaySurface?: string }) | undefined;
  return { label, surface: SURFACE_LABELS[settings?.displaySurface ?? ''] ?? '屏幕共享' };
}

export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'] as const;
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = value >= 10 ? String(Math.round(value)) : value.toFixed(1);
  return `${rounded} ${units[index] ?? 'GB'}`;
}

export function recordingFileName(name: string, extension: 'webm' | 'mp4'): string {
  const safe = name
    .trim()
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, MAX_NAME);
  return `${safe || DEFAULT_NAME}.${extension}`;
}
