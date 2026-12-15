import { describe, expect, it } from 'vitest';
import {
  decodeVideoEdit,
  emptyProject,
  formatTimecode,
  matchRelinkFiles,
  parseSeconds,
  reviewProject,
  secondsText,
  type TimelineSegment,
  type VideoClip,
  type VideoProject,
} from './editor';

const clip: VideoClip = {
  id: 'clip-1',
  name: 'intro.mp4',
  size: 2048,
  type: 'video/mp4',
  durationMs: 5000,
  width: 1280,
  height: 720,
  lastModified: 1_700_000_000_000,
};

const segment: TimelineSegment = {
  id: 'seg-1',
  clipId: clip.id,
  startMs: 500,
  endMs: 3000,
};

const project: VideoProject = {
  version: 1,
  title: '测试短片',
  clips: [clip],
  segments: [segment],
};

describe('视频剪辑数据', () => {
  it('decodes clip metadata and rejects ranges outside the source clip', () => {
    expect(decodeVideoEdit({})).toEqual(emptyProject());
    expect(decodeVideoEdit(JSON.parse(JSON.stringify(project)))).toEqual(project);
    expect(() =>
      decodeVideoEdit({
        ...project,
        segments: [{ ...segment, endMs: 6000 }],
      }),
    ).toThrow('已保存的时间线引用了无效的素材范围。');
    expect(() =>
      decodeVideoEdit({
        ...project,
        clips: [{ ...clip, width: 10_000 }],
      }),
    ).toThrow('无法读取已保存的剪辑信息。');

    const review = reviewProject({
      ...project,
      segments: [{ ...segment, endMs: 6000 }],
    });
    expect(review.valid).toBe(false);
    expect(review.errors[segment.id]).toContain('出点不能超过素材时长');
  });

  it('relinks only files with matching name, size and kind', () => {
    const matched = matchRelinkFiles(
      [{ name: 'intro.mp4', size: 2048, type: 'video/mp4', lastModified: clip.lastModified }],
      [clip],
    );
    expect(matched.matches).toEqual([{ clip, fileIndex: 0 }]);
    expect(matched.unmatched).toEqual([]);

    const wrongSize = matchRelinkFiles(
      [{ name: 'intro.mp4', size: 999, type: 'video/mp4' }],
      [clip],
    );
    expect(wrongSize.matches).toHaveLength(0);
    expect(wrongSize.unmatched).toEqual([0]);

    const wrongKind = matchRelinkFiles(
      [{ name: 'intro.mp4', size: 2048, type: 'audio/mp4' }],
      [clip],
    );
    expect(wrongKind.matches).toHaveLength(0);
  });

  it('parses point values and formats timecodes deterministically', () => {
    expect(parseSeconds('1.5')).toBe(1500);
    expect(parseSeconds('0.025')).toBe(25);
    expect(parseSeconds('-1')).toBeNull();
    expect(parseSeconds('abc')).toBeNull();
    expect(secondsText(1500)).toBe('1.5');
    expect(secondsText(5004)).toBe('5.004');
    expect(formatTimecode(65_000)).toBe('01:05.0');
  });
});
