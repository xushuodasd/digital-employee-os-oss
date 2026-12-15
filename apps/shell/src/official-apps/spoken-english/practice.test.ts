import { describe, expect, it } from 'vitest';
import {
  analyzePace,
  analyzeVolume,
  countWords,
  decodePracticeState,
  formatSeconds,
  MAX_RECORDS,
  MAX_SECONDS,
  MAX_TRANSCRIPT,
  reviewAttempt,
  secondsFromDuration,
  type PracticeAttempt,
  type PracticeRecord,
} from './practice';

function validRecord(overrides: Partial<PracticeRecord> = {}): PracticeRecord {
  return {
    id: 'record-1',
    topicId: 'self-intro',
    createdAt: '2026-12-04T08:30:00.000Z',
    durationSec: 30,
    transcript: 'Hello, my name is Lin and I enjoy hiking.',
    transcriptSource: 'manual',
    audio: { captured: true, average: 0.12, peak: 0.4, samples: 300 },
    selfAssessment: { fluency: 4, clarity: 3, note: '注意停顿。' },
    ...overrides,
  };
}

function attempt(overrides: Partial<PracticeAttempt> = {}): PracticeAttempt {
  return {
    id: 'attempt-1',
    topicId: 'cafe-order',
    createdAt: '2026-12-04T09:00:00.000Z',
    durationSec: 40,
    transcript: '  Good morning. Could I have a latte, please?  ',
    transcriptSource: 'manual',
    audio: null,
    fluency: 4,
    clarity: 3,
    note: ' 语速还可以 ',
    ...overrides,
  };
}

describe('练习记录解码', () => {
  it('treats empty state as a fresh history and round-trips a valid record', () => {
    expect(decodePracticeState({})).toEqual({ version: 1, records: [] });
    const record = validRecord();
    expect(decodePracticeState({ version: 1, records: [record] })).toEqual({
      version: 1,
      records: [record],
    });
  });

  it('rejects unsupported versions, unknown topics, duplicates and out-of-range data', () => {
    expect(() => decodePracticeState({ version: 2, records: [] })).toThrow('无法读取');
    expect(() =>
      decodePracticeState({ version: 1, records: [validRecord({ topicId: 'unknown' as never })] }),
    ).toThrow('无法读取');
    expect(() =>
      decodePracticeState({
        version: 1,
        records: [validRecord(), validRecord()],
      }),
    ).toThrow('无法读取');
    expect(() =>
      decodePracticeState({
        version: 1,
        records: [validRecord({ transcript: '   ' })],
      }),
    ).toThrow('无法读取');
    expect(() =>
      decodePracticeState({
        version: 1,
        records: [
          validRecord({
            audio: { captured: true, average: 1.4, peak: 0.2, samples: 20 },
          }),
        ],
      }),
    ).toThrow('无法读取');
    expect(() =>
      decodePracticeState({
        version: 1,
        records: Array.from({ length: MAX_RECORDS + 1 }, (_, index) =>
          validRecord({ id: `record-${index}` }),
        ),
      }),
    ).toThrow('无法读取');
  });

  it('rejects transcripts and notes beyond their limits', () => {
    expect(() =>
      decodePracticeState({
        version: 1,
        records: [validRecord({ transcript: 'a'.repeat(MAX_TRANSCRIPT + 1) })],
      }),
    ).toThrow('无法读取');
    expect(() =>
      decodePracticeState({
        version: 1,
        records: [
          validRecord({ selfAssessment: { fluency: 4, clarity: 3, note: 'n'.repeat(401) } }),
        ],
      }),
    ).toThrow('无法读取');
  });
});

describe('语速与时长反馈', () => {
  it('counts English words and derives words per minute from actual duration', () => {
    const transcript =
      'Hello, my name is Lin. I work as a product assistant in Beijing. I usually start my day by checking messages and planning three important tasks. In my free time I enjoy hiking and taking photos. I am practising English because I want to join online meetings with more confidence.';
    expect(countWords(transcript)).toBe(50);
    expect(analyzePace(transcript, 30)).toMatchObject({
      words: 50,
      wpm: 100,
      label: '节奏适中',
    });
    expect(analyzePace('one two three', 10).label).toBe('语速偏慢');
    expect(analyzePace('', 30)).toMatchObject({ words: 0, wpm: 0, label: '缺少口述文本' });
  });

  it('formats and bounds elapsed practice time', () => {
    expect(formatSeconds(65)).toBe('1:05');
    expect(secondsFromDuration(0)).toBe(1);
    expect(secondsFromDuration(29_600)).toBe(30);
    expect(secondsFromDuration(MAX_SECONDS * 1000 * 2)).toBe(MAX_SECONDS);
  });
});

describe('音量与自评校验', () => {
  it('marks silent audio usable instead of blocking it', () => {
    expect(analyzeVolume({ captured: true, average: 0, peak: 0.002, samples: 300 })).toMatchObject({
      label: '几乎无声',
      silent: true,
      hasData: true,
    });
    expect(analyzeVolume(null)).toMatchObject({ label: '未采集音量', hasData: false });
    expect(analyzeVolume({ captured: true, average: 0.12, peak: 0.4, samples: 300 })).toMatchObject(
      {
        label: '音量适中',
        averagePercent: 12,
        peakPercent: 40,
      },
    );
  });

  it('builds a trimmed record only after both self-assessment scores are chosen', () => {
    const reviewed = reviewAttempt(attempt());
    expect(reviewed).toMatchObject({
      errors: [],
      record: {
        transcript: 'Good morning. Could I have a latte, please?',
        selfAssessment: { fluency: 4, clarity: 3, note: '语速还可以' },
      },
    });
    expect(
      decodePracticeState({ version: 1, records: [reviewed.record as PracticeRecord] }),
    ).toMatchObject({
      records: [{ selfAssessment: { note: '语速还可以' } }],
    });
    const missing = reviewAttempt(attempt({ fluency: null, clarity: null }));
    expect(missing.record).toBeNull();
    expect(missing.errors).toEqual([
      '请为流利度选择 1 到 5 分。',
      '请为发音清晰度选择 1 到 5 分。',
    ]);
    expect(reviewAttempt(attempt({ transcript: '   ' })).record).toBeNull();
    expect(reviewAttempt(attempt({ transcript: '只有中文' })).errors).toContain(
      '口述文本中至少需要一个英文单词，才能计算语速。',
    );
  });
});
