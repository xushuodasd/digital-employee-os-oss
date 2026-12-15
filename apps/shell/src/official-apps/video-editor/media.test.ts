import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportFileName } from './editor';
import { chooseOutputSize, readVideoMetadata, selectExportMimeType } from './media';

describe('视频导出参数', () => {
  it('fits the largest source into an even, bounded frame', () => {
    expect(chooseOutputSize([{ width: 1920, height: 1080 }])).toEqual({
      width: 1280,
      height: 720,
    });
    expect(chooseOutputSize([{ width: 1080, height: 1920 }])).toEqual({
      width: 404,
      height: 720,
    });
    expect(chooseOutputSize([{ width: 640, height: 360 }])).toEqual({
      width: 640,
      height: 360,
    });
  });

  it('selects a supported recording type and a matching file name', () => {
    expect(selectExportMimeType((type) => type === 'video/webm;codecs=vp8,opus')).toBe(
      'video/webm;codecs=vp8,opus',
    );
    expect(selectExportMimeType(() => false)).toBe('');
    expect(exportFileName('项目/阶段 1', 'video/webm')).toBe('项目-阶段 1-剪辑.webm');
    expect(exportFileName('', 'video/mp4')).toBe('视频剪辑.mp4');
  });
});

function fixtureMetadata(duration: number) {
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:fixture-video'),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(duration);
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(160);
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(90);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (this.hasAttribute('src')) this.dispatchEvent(new Event('loadedmetadata'));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('video metadata', () => {
  it('accepts finalized WebM with a finite duration', async () => {
    fixtureMetadata(2.137);
    await expect(
      readVideoMetadata(new File(['fixture'], '录屏.webm', { type: 'video/webm' })),
    ).resolves.toEqual({ durationMs: 2137, width: 160, height: 90 });
  });

  it('explains how to recover when old WebM omits its duration', async () => {
    fixtureMetadata(Infinity);
    await expect(readVideoMetadata(new File(['fixture'], '旧录屏.WEBM'))).rejects.toThrow(
      '这段 WebM 缺少可用于剪辑的时长。请用画板录屏重新生成，或转换为 MP4 后再导入。',
    );
  });
});
