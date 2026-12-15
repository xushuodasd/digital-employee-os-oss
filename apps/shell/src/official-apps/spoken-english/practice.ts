import { newId } from '../../shell/id';
import { isTopicId, type TopicId } from './topics';

export const MAX_RECORDS = 20;
export const MAX_TRANSCRIPT = 1200;
export const MAX_NOTE = 400;
export const MAX_SECONDS = 600;
export const MAX_LEVEL_SAMPLES = 20_000;
export const TARGET_WPM_MIN = 80;
export const TARGET_WPM_MAX = 150;
export const SILENT_PEAK = 0.01;

export type TranscriptSource = 'manual' | 'sample';

export type LevelSummary = {
  average: number;
  peak: number;
  samples: number;
};

export type VolumeSummary = LevelSummary & { captured: boolean };

export type SelfAssessment = {
  fluency: number;
  clarity: number;
  note: string;
};

export type PracticeRecord = {
  id: string;
  topicId: TopicId;
  createdAt: string;
  durationSec: number;
  transcript: string;
  transcriptSource: TranscriptSource;
  audio: VolumeSummary | null;
  selfAssessment: SelfAssessment;
};

export type PracticeState = {
  version: 1;
  records: PracticeRecord[];
};

export type PracticeAttempt = {
  id: string;
  topicId: TopicId;
  createdAt: string;
  durationSec: number;
  transcript: string;
  transcriptSource: TranscriptSource;
  audio: VolumeSummary | null;
  fluency: number | null;
  clarity: number | null;
  note: string;
};

export function emptyPracticeState(): PracticeState {
  return { version: 1, records: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isText(value: unknown, limit: number, optional = false): value is string {
  return typeof value === 'string' && value.length <= limit && (optional || Boolean(value.trim()));
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isUnitFraction(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isScore(value: unknown): value is number {
  return isIntegerIn(value, 1, 5);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function isLevelSummary(value: unknown): value is LevelSummary {
  return (
    isRecord(value) &&
    isUnitFraction(value.average) &&
    isUnitFraction(value.peak) &&
    isIntegerIn(value.samples, 0, MAX_LEVEL_SAMPLES)
  );
}

function isVolumeSummary(value: unknown): value is VolumeSummary {
  return isRecord(value) && typeof value.captured === 'boolean' && isLevelSummary(value);
}

function isSelfAssessment(value: unknown): value is SelfAssessment {
  return (
    isRecord(value) &&
    isScore(value.fluency) &&
    isScore(value.clarity) &&
    isText(value.note, MAX_NOTE, true)
  );
}

function isPracticeRecord(value: unknown): value is PracticeRecord {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(value.id) &&
    isTopicId(value.topicId) &&
    isTimestamp(value.createdAt) &&
    isIntegerIn(value.durationSec, 1, MAX_SECONDS) &&
    isText(value.transcript, MAX_TRANSCRIPT) &&
    (value.transcriptSource === 'manual' || value.transcriptSource === 'sample') &&
    (value.audio === null || isVolumeSummary(value.audio)) &&
    isSelfAssessment(value.selfAssessment)
  );
}

export function decodePracticeState(data: unknown): PracticeState {
  if (!isRecord(data)) throw new Error('无法读取已保存的练习记录。');
  if (!Object.keys(data).length) return emptyPracticeState();
  const { version, records } = data;
  if (
    version !== 1 ||
    !Array.isArray(records) ||
    records.length > MAX_RECORDS ||
    !records.every(isPracticeRecord) ||
    new Set(records.map(({ id }) => id)).size !== records.length
  ) {
    throw new Error('无法读取已保存的练习记录，请重新加载。');
  }
  return {
    version: 1,
    records: records.map((record) => ({
      id: record.id,
      topicId: record.topicId,
      createdAt: record.createdAt,
      durationSec: record.durationSec,
      transcript: record.transcript,
      transcriptSource: record.transcriptSource,
      audio: record.audio
        ? {
            captured: record.audio.captured,
            average: record.audio.average,
            peak: record.audio.peak,
            samples: record.audio.samples,
          }
        : null,
      selfAssessment: {
        fluency: record.selfAssessment.fluency,
        clarity: record.selfAssessment.clarity,
        note: record.selfAssessment.note,
      },
    })),
  };
}

export function createAttempt(
  topicId: TopicId,
  durationSec: number,
  audio: VolumeSummary | null,
): PracticeAttempt {
  return {
    id: newId(),
    topicId,
    createdAt: new Date().toISOString(),
    durationSec,
    transcript: '',
    transcriptSource: 'manual',
    audio,
    fluency: null,
    clarity: null,
    note: '',
  };
}

export function secondsFromDuration(durationMs: number): number {
  return Math.min(MAX_SECONDS, Math.max(1, Math.round(durationMs / 1000)));
}

export function reviewAttempt(attempt: PracticeAttempt): {
  record: PracticeRecord | null;
  errors: string[];
} {
  const errors: string[] = [];
  const transcript = attempt.transcript.trim();
  const note = attempt.note.trim();
  if (!transcript) errors.push('请填写口述文本，或填入示例转写后再保存。');
  if (transcript.length > MAX_TRANSCRIPT) {
    errors.push(`口述文本请控制在 ${MAX_TRANSCRIPT} 个字符以内。`);
  }
  if (transcript && countWords(transcript) === 0) {
    errors.push('口述文本中至少需要一个英文单词，才能计算语速。');
  }
  if (attempt.durationSec < 1 || attempt.durationSec > MAX_SECONDS) {
    errors.push(`练习时长须在 1 秒到 ${MAX_SECONDS} 秒之间。`);
  }
  if (attempt.fluency === null) errors.push('请为流利度选择 1 到 5 分。');
  if (attempt.clarity === null) errors.push('请为发音清晰度选择 1 到 5 分。');
  if (note.length > MAX_NOTE) errors.push(`自我观察请控制在 ${MAX_NOTE} 字以内。`);
  if (errors.length || attempt.fluency === null || attempt.clarity === null) {
    return { record: null, errors };
  }
  return {
    record: {
      id: attempt.id,
      topicId: attempt.topicId,
      createdAt: attempt.createdAt,
      durationSec: attempt.durationSec,
      transcript,
      transcriptSource: attempt.transcriptSource,
      audio: attempt.audio
        ? {
            captured: attempt.audio.captured,
            average: attempt.audio.average,
            peak: attempt.audio.peak,
            samples: attempt.audio.samples,
          }
        : null,
      selfAssessment: {
        fluency: attempt.fluency,
        clarity: attempt.clarity,
        note,
      },
    },
    errors,
  };
}

const wordPattern = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

export function countWords(transcript: string): number {
  return transcript.match(wordPattern)?.length ?? 0;
}

export type PaceFeedback = {
  words: number;
  wpm: number;
  label: string;
  detail: string;
};

export function analyzePace(transcript: string, durationSec: number): PaceFeedback {
  const words = countWords(transcript);
  const wpm = durationSec > 0 ? Math.round((words * 60) / durationSec) : 0;
  if (!words) {
    return {
      words,
      wpm,
      label: '缺少口述文本',
      detail: '填写英文口述文本后，才能按实际时长计算语速。',
    };
  }
  if (wpm < 60) {
    return { words, wpm, label: '语速偏慢', detail: '先保证句子完整，再逐步减少停顿。' };
  }
  if (wpm < TARGET_WPM_MIN) {
    return { words, wpm, label: '略慢', detail: '表达完整的前提下，可以尝试更连贯一些。' };
  }
  if (wpm <= TARGET_WPM_MAX) {
    return { words, wpm, label: '节奏适中', detail: '落在日常交流的舒适区间内。' };
  }
  if (wpm <= 190) {
    return { words, wpm, label: '略快', detail: '留意重音和停顿，避免吞音。' };
  }
  return { words, wpm, label: '语速很快', detail: '放慢一点，让听众更容易跟上。' };
}

export type VolumeFeedback = {
  label: string;
  detail: string;
  silent: boolean;
  hasData: boolean;
  averagePercent: number;
  peakPercent: number;
};

export function analyzeVolume(audio: VolumeSummary | null): VolumeFeedback {
  if (!audio) {
    return {
      label: '未采集音量',
      detail: '计时练习不访问麦克风，因此没有音量数据。',
      silent: false,
      hasData: false,
      averagePercent: 0,
      peakPercent: 0,
    };
  }
  const averagePercent = Math.round(audio.average * 100);
  const peakPercent = Math.round(audio.peak * 100);
  if (audio.samples === 0) {
    return {
      label: '未获得音量数据',
      detail: '浏览器没有返回实时电平，录音与保存不受影响。',
      silent: false,
      hasData: false,
      averagePercent,
      peakPercent,
    };
  }
  if (audio.peak < SILENT_PEAK) {
    return {
      label: '几乎无声',
      detail: '回听录音，确认麦克风是否静音或被遮挡。仍可填写文本和自评后保存。',
      silent: true,
      hasData: true,
      averagePercent,
      peakPercent,
    };
  }
  if (audio.average < 0.03) {
    return {
      label: '声音偏小',
      detail: '麦克风收到的声音较弱，可以靠近一点再试。',
      silent: false,
      hasData: true,
      averagePercent,
      peakPercent,
    };
  }
  if (audio.average > 0.28) {
    return {
      label: '音量偏大',
      detail: '距离麦克风太近时容易失真，下一次可以稍微退后。',
      silent: false,
      hasData: true,
      averagePercent,
      peakPercent,
    };
  }
  return {
    label: '音量适中',
    detail: '麦克风收到了稳定的输入电平。',
    silent: false,
    hasData: true,
    averagePercent,
    peakPercent,
  };
}

export function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) ? dateFormat.format(date) : iso;
}
