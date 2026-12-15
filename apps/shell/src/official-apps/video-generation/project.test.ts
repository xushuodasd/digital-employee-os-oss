import { describe, expect, it } from 'vitest';
import {
  createScene,
  decodeProject,
  narrationTiming,
  projectDuration,
  validateProject,
  type Project,
} from './project';

function scene(overrides: Partial<ReturnType<typeof createScene>> = {}) {
  return {
    ...createScene(),
    id: 'scene-1',
    heading: '站台',
    subtitle: '城市醒来',
    narration: '清晨六点的地铁站台',
    clip: { name: 'platform.mp4', mimeType: 'video/mp4', durationSeconds: 8 },
    trimStartSeconds: 1,
    trimEndSeconds: 6,
    ...overrides,
  };
}

function project(overrides: Partial<Project> = {}): Project {
  return {
    version: 1,
    title: '清晨通勤',
    scenes: [scene()],
    generation: null,
    ...overrides,
  };
}

describe('短片项目数据', () => {
  it('decodes a persisted project and keeps exact trim timing', () => {
    const decoded = decodeProject(project() as unknown as Record<string, unknown>);
    expect(decoded.title).toBe('清晨通勤');
    expect(decoded.scenes[0]?.trimStartSeconds).toBe(1);
    expect(projectDuration(decoded)).toBe(5);
  });

  it('rejects clips trimmed beyond their source duration', () => {
    const invalid = project({ scenes: [scene({ trimEndSeconds: 9 })] });
    expect(() => decodeProject(invalid as unknown as Record<string, unknown>)).toThrow(
      '无法读取此版本的短片项目',
    );
  });

  it('rejects unsupported versions and malformed generation snapshots', () => {
    expect(() =>
      decodeProject({ ...project(), version: 2 } as unknown as Record<string, unknown>),
    ).toThrow('无法读取此版本的短片项目');
    expect(() =>
      decodeProject({
        ...project(),
        generation: {
          idempotencyKey: 'key',
          modelId: 'model',
          input: { text: '', video: { durationSeconds: 3 } },
          invocationId: null,
          submittedAt: '2026-12-04T00:00:00.000Z',
        },
      } as unknown as Record<string, unknown>),
    ).toThrow('无法读取此版本的短片项目');
  });

  it('estimates narration timing and reports overlong or sparse voice tracks', () => {
    const long = narrationTiming(
      scene({ narration: '这是一段远远超过五秒钟时长的旁白文字内容，用来核对口播节奏是否合适' }),
    );
    expect(long.state).toBe('long');
    expect(long.estimatedSeconds).toBeGreaterThan(5);

    const short = narrationTiming(scene({ narration: '站台' }));
    expect(short.state).toBe('short');
    expect(short.sceneSeconds).toBe(5);
    expect(narrationTiming(scene({ narration: '' })).state).toBe('empty');
  });

  it('round-trips the exact project that is saved', () => {
    const original = project();
    expect(validateProject(original)).toEqual(original);
  });
});
