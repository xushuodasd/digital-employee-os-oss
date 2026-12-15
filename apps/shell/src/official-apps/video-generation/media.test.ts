import { describe, expect, it } from 'vitest';
import { decodeVideoBase64, exportFileName, nearestAspectRatio, validateVideoFile } from './media';

function mp4Base64() {
  const bytes = new Uint8Array(24);
  bytes.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70], 0);
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 8);
  return btoa(String.fromCharCode(...bytes));
}

describe('视频素材', () => {
  it('decodes generated base64 into a playable MP4 blob', () => {
    const blob = decodeVideoBase64(mp4Base64());
    expect(blob.type).toBe('video/mp4');
    expect(blob.size).toBe(24);
  });

  it('rejects data that is not an MP4 container', () => {
    expect(() => decodeVideoBase64(btoa('not-a-video-here'))).toThrow('不是可播放的 MP4 文件');
    expect(() => decodeVideoBase64('***')).toThrow('不是有效的视频数据');
  });

  it('accepts supported video files and explains unsupported imports', () => {
    expect(
      validateVideoFile(new File([new Uint8Array([1])], 'clip.mp4', { type: 'video/mp4' })),
    ).toBeNull();
    expect(
      validateVideoFile(new File([new Uint8Array([1])], 'clip.avi', { type: 'video/x-msvideo' })),
    ).toContain('仅支持');
    expect(validateVideoFile(new File([], 'empty.mp4', { type: 'video/mp4' }))).toContain(
      '视频文件为空',
    );
  });

  it('derives the nearest adaptive aspect ratio and safe export names', () => {
    expect(nearestAspectRatio(1920, 1080)).toBe('16:9');
    expect(nearestAspectRatio(1080, 1920)).toBe('9:16');
    expect(nearestAspectRatio(1000, 1000)).toBe('1:1');
    expect(exportFileName(' 清晨/通勤 ', 'video/mp4')).toBe('清晨-通勤.mp4');
    expect(exportFileName('', 'video/webm')).toBe('未命名短片.webm');
  });
});
