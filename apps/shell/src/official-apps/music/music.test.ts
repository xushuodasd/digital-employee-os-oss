import { describe, expect, it } from 'vitest';
import {
  compareBriefs,
  decodeMusicProject,
  MAX_VERSIONS,
  reviewMusicProject,
  type MusicBrief,
  type MusicProject,
} from './music';

const brief: MusicBrief = {
  purpose: '验收短片开场',
  mood: 'bright',
  tempo: 112,
  key: 'G',
  durationSec: 30,
  arrangement: 'strings',
  seed: 7,
};

const versionA = { id: 'version-a', name: '变奏 A', brief };

const project: MusicProject = {
  version: 1,
  brief,
  versions: [versionA],
  selectedId: 'version-a',
};

describe('音乐方案数据', () => {
  it('treats an empty record as a fresh project and round-trips a full payload', () => {
    const empty = decodeMusicProject({});
    expect(empty).toMatchObject({ version: 1, versions: [], selectedId: null });
    expect(empty.brief.purpose).toBe('');
    expect(decodeMusicProject(JSON.parse(JSON.stringify(project)))).toEqual(project);
  });

  it('rejects unsupported versions, over-limit versions and invalid selections', () => {
    expect(() => decodeMusicProject({ ...project, version: 2 })).toThrow('无法读取此版本');
    expect(() =>
      decodeMusicProject({
        ...project,
        versions: Array.from({ length: MAX_VERSIONS + 1 }, (_, index) => ({
          id: `version-${index}`,
          name: `版本 ${index}`,
          brief,
        })),
        selectedId: 'version-0',
      }),
    ).toThrow(`最多保存 ${MAX_VERSIONS} 个版本`);
    expect(() => decodeMusicProject({ ...project, selectedId: 'missing' })).toThrow(
      '当前版本选择无效',
    );
    expect(() =>
      decodeMusicProject({
        ...project,
        versions: [versionA, { ...versionA, name: '重复' }],
      }),
    ).toThrow('音乐版本标识无效');
  });

  it('rejects values outside the bounded schema and reports them before a save', () => {
    expect(() => decodeMusicProject({ ...project, brief: { ...brief, tempo: 181 } })).toThrow(
      '速度需为 60 至 180',
    );
    expect(() => decodeMusicProject({ ...project, brief: { ...brief, durationSec: 90 } })).toThrow(
      '时长需为 15、30、45 或 60 秒',
    );
    expect(() => decodeMusicProject({ ...project, brief: { ...brief, mood: 'noise' } })).toThrow(
      '无法识别情绪选项',
    );
    expect(() =>
      decodeMusicProject({
        ...project,
        versions: [{ id: 'version-a', name: '   ', brief }],
      }),
    ).toThrow('版本名称需为 1 至 40 个字符');

    const review = reviewMusicProject({ ...project, brief: { ...brief, purpose: '  ' } });
    expect(review.project).toBeNull();
    expect(review.error).toContain('用途需为 1 至 60 个字符');
  });

  it('compares two briefs with readable labels and marks only real differences', () => {
    const rows = compareBriefs(brief, { ...brief, tempo: 120, seed: 8 });
    expect(rows.find((row) => row.label === '速度')).toMatchObject({
      left: '112 BPM',
      right: '120 BPM',
      different: true,
    });
    expect(rows.find((row) => row.label === '调性')).toMatchObject({
      left: 'G',
      right: 'G',
      different: false,
    });
    expect(rows.find((row) => row.label === '变体种子')?.different).toBe(true);
  });
});
