import { afterEach, describe, expect, it, vi } from 'vitest';
import { animationFileName, pickAnimationFormat, safeFileTitle, stillFileName } from './export';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('export formats', () => {
  it('creates bounded filenames that cannot escape the download name', () => {
    expect(stillFileName('曜石 / 音响: v2')).toBe('3D静帧-曜石 _ 音响_ v2.png');
    expect(animationFileName('回归测试', 'webm')).toBe('3D动画-回归测试.webm');
    expect(animationFileName('   ', 'mp4')).toBe('3D动画-未命名场景.mp4');
    expect(safeFileTitle('a'.repeat(120))).toHaveLength(60);
  });

  it('reports unsupported recording explicitly and prefers a playable WebM codec', () => {
    expect(pickAnimationFormat()).toBeNull();

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mimeType: string) => mimeType === 'video/webm;codecs=vp8',
    });
    expect(pickAnimationFormat()).toEqual({
      mimeType: 'video/webm;codecs=vp8',
      extension: 'webm',
    });

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mimeType: string) => mimeType === 'video/mp4',
    });
    expect(pickAnimationFormat()).toEqual({ mimeType: 'video/mp4', extension: 'mp4' });
  });
});
