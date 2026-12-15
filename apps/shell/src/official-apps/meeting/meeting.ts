import { newId } from '../../shell/id';
import { bounded, isoDate, record } from '../text-evidence/source';

export const MAX_TRANSCRIPT_CHARS = 20_000;
export const MAX_TRANSCRIPT_LINES = 800;
export const MAX_IMPORT_BYTES = 64 * 1024;
export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const MAX_TITLE = 100;
export const MAX_TOPIC_TITLE = 120;
export const MAX_DECISION = 400;
export const MAX_ACTION_TITLE = 300;
export const MAX_OWNER = 40;
export const MAX_DUE = 40;
export const MAX_TOPICS = 30;
export const MAX_DECISIONS = 60;
export const MAX_ACTIONS = 60;

export type ParsedLine = {
  line: number;
  time: string;
  speaker: string;
  text: string;
};

export type Topic = {
  id: string;
  title: string;
  /** 0 means the item was added by hand and has no source line. */
  line: number;
};

export type Decision = {
  id: string;
  text: string;
  line: number;
};

export type ActionItem = {
  id: string;
  title: string;
  owner: string;
  due: string;
  line: number;
};

export type MeetingNote = {
  version: 1;
  title: string;
  date: string;
  transcript: string;
  topics: Topic[];
  decisions: Decision[];
  actions: ActionItem[];
};

export type SuggestResult = {
  topics: Topic[];
  decisions: Decision[];
  actions: ActionItem[];
  truncated: boolean;
};

export type ReviewResult = {
  note: MeetingNote;
  errors: Record<string, string>;
  valid: boolean;
};

export function emptyMeeting(): MeetingNote {
  return {
    version: 1,
    title: '',
    date: '',
    transcript: '',
    topics: [],
    decisions: [],
    actions: [],
  };
}

const timestampAtStart = /^[\[（(]?(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)[\]）)]?/;
const timeRange = /^\s*-->\s*[\[（(]?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?[\]）)]?\s*/;
const speakerField = /^(.{1,24}?)\s*[：:]\s*(.*)$/;

const nonSpeakerPrefixes = new Set([
  '议题',
  '主题',
  '议程',
  '决定',
  '决议',
  '结论',
  '共识',
  '一致意见',
  '待办',
  '行动项',
  '行动',
  '任务',
  '下一步',
  '会后',
  '备注',
  '说明',
  '时间',
  '地点',
  '参会人',
  '参会人员',
  '参会者',
  '主持人',
  '主持',
  '记录人',
  '会议',
  '附件',
  '资料',
  '注意',
  '提醒',
  '通知',
  '要求',
  '问题',
  '风险',
  '背景',
  '目标',
  '计划',
  '方案',
  '建议',
  '原则',
  '范围',
  '上线',
  '发布',
  'note',
  'action',
  'decision',
  'summary',
  'topic',
  'date',
  'time',
  'attendees',
  'http',
  'https',
  'www',
  'url',
  'mailto',
]);

const topicTag = /^(?:#{1,3}\s+|(?:议题|主题|议程)\s*[:：]\s*)(.+)$/;
const decisionTag = /^(?:决定|决议|结论|共识|一致意见)\s*[:：]\s*(.+)$/;
const actionTag = /^(?:待办|行动项|行动|任务|下一步|会后)\s*[:：]\s*(.+)$/;
const sentencePattern = /[^。！？!?；;\n]+[。！？!?；;]?/g;
const questionWords = /(?:是否|要不要|能不能|可不可以|有没有|能否|吗|呢)/;
const decisionCue = /(?:决定|确定|定了|通过|达成一致|结论|统一意见|同意采用)/;
const actionCue = /(?:负责|跟进|落实|提交|完成|整理|安排|同步|推进|更新|截止|复盘)/;
const negativeDecision = /(?:不通过|未通过|没通过|不能通过|无法通过)/g;
const settledAction =
  /(?:已完成|已经完成|完成了|已提交|已经提交|已整理|已经整理|已更新|已经更新|已安排|已经安排|已同步|已经同步|已落实|已经落实)/;
const genericOwners = new Set([
  '我们',
  '我这边',
  '这边',
  '大家',
  '各位',
  '团队',
  '全员',
  '相关',
  '有关',
  '负责人',
  '责任人',
  '主持人',
  '本人',
]);
const namePattern = String.raw`[\p{Script=Han}·]{2,6}|[A-Za-z][A-Za-z .-]{1,19}`;
const ownerPatterns = [
  new RegExp(String.raw`(?:负责人|责任人)\s*[:：]?\s*(${namePattern})`, 'u'),
  new RegExp(
    String.raw`(?:请|由|让)\s*(${namePattern})\s*(?:负责|来|跟进|落实|提交|完成|整理|安排|同步|推进|更新|复盘)`,
    'u',
  ),
  new RegExp(
    String.raw`(${namePattern})\s*(?:负责|跟进|落实|提交|完成|整理|安排|同步|推进|更新|复盘)`,
    'u',
  ),
];
const firstPersonAction =
  /(?:^|[，,。；;\s])(?:我这边|我|本人|这边)(?:负责|来|跟进|落实|提交|完成|整理|安排|同步|推进|更新|复盘)/;
const duePatterns = [
  /\b(\d{4}[-/]\d{1,2}[-/]\d{1,2})\b/,
  /(\d{1,2}月\d{1,2}[日号])/,
  /((?:本|下)?周[一二三四五六日天])/,
  /((?:本|下)?月(?:底|初|\d{1,2}[日号])?)/,
  /((?:本|下)季度)/,
  /(今天|明天|后天|本周内|下周内)/,
];

function normalizeTime(value: string) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(value);
  const hours = match?.[1];
  const minutes = match?.[2];
  if (!hours || !minutes) return '';
  const seconds = match?.[3];
  return `${String(Number(hours)).padStart(2, '0')}:${minutes}${seconds ? `:${seconds}` : ''}`;
}

function isSpeaker(value: string) {
  const candidate = value.trim();
  if (!candidate || candidate.length > 20) return false;
  if (/^\d+[.、)）]?$/.test(candidate)) return false;
  if (nonSpeakerPrefixes.has(candidate.toLocaleLowerCase('zh-CN'))) return false;
  return /^[\p{L}\p{N}\s·._\-（）()]{1,20}$/u.test(candidate);
}

/**
 * Reads the common transcript layouts: `[00:01:23] 姓名：内容`,
 * `00:01:23 - 姓名: 内容`, and plain text lines. Times are optional.
 * Blank lines are skipped but original line numbers are kept for citations.
 */
export function parseTranscript(transcript: string): ParsedLine[] {
  const source = transcript.replace(/\r\n?/g, '\n').split('\n');
  const lines: ParsedLine[] = [];
  let pendingTime = '';

  source.forEach((raw, index) => {
    let rest = raw.trim();
    if (!rest) return;

    // A bare SRT sequence number is not transcript content.
    if (/^\d{1,6}$/.test(rest) && /^\s*[\[（(]?\d{1,2}:\d{2}/.test(source[index + 1] ?? '')) {
      return;
    }

    let time = '';
    const stamp = timestampAtStart.exec(rest);
    if (stamp?.[1]) {
      pendingTime = '';
      time = normalizeTime(stamp[1]);
      rest = rest.slice(stamp[0].length).trim();
      const range = timeRange.exec(rest);
      if (range) rest = rest.slice(range[0].length).trim();
      rest = rest.replace(/^[-–—]\s*/, '');
    } else if (pendingTime) {
      time = pendingTime;
      pendingTime = '';
    }

    if (!rest) {
      if (time) pendingTime = time;
      return;
    }

    let speaker = '';
    let text = rest;
    const speakerMatch = speakerField.exec(rest);
    if (speakerMatch?.[1] && isSpeaker(speakerMatch[1])) {
      speaker = speakerMatch[1].trim();
      text = (speakerMatch[2] ?? '').trim();
    }
    if (!text) return;
    lines.push({ line: index + 1, time, speaker, text });
  });

  return lines;
}

export function transcriptIssue(transcript: string): string | null {
  if (!transcript.trim()) return '请粘贴或导入会议文字稿。';
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    return `文字稿不能超过 ${MAX_TRANSCRIPT_CHARS} 字。`;
  }
  if (transcript.split(/\r\n|\r|\n/).filter((line) => line.trim()).length > MAX_TRANSCRIPT_LINES) {
    return `文字稿不能超过 ${MAX_TRANSCRIPT_LINES} 行。`;
  }
  return null;
}

function clip(value: string, limit: number) {
  const text = value.trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function cleanSentence(value: string) {
  return value
    .trim()
    .replace(/^[-–—*]\s*/, '')
    .replace(/[。；;、，,]+$/u, '')
    .trim();
}

function sentences(text: string) {
  return (text.match(sentencePattern) ?? []).map((sentence) => sentence.trim()).filter(Boolean);
}

function isQuestion(sentence: string) {
  return /[?？]\s*$/.test(sentence) || questionWords.test(sentence);
}

function hasDecisionCue(sentence: string) {
  return decisionCue.test(sentence.replace(negativeDecision, ''));
}

function hasActionCue(sentence: string) {
  return !settledAction.test(sentence) && actionCue.test(sentence);
}

function cueSentence(text: string, test: (sentence: string) => boolean): string | null {
  for (const sentence of sentences(text)) {
    if (isQuestion(sentence)) continue;
    if (test(sentence)) return sentence;
  }
  return null;
}

function decisionText(sentence: string) {
  const cleaned = cleanSentence(
    sentence.replace(
      /^[，,\s]*(?:我们|大家|会上|会议|经讨论|经过讨论|最终)?\s*(?:决定|确定|定了|达成一致|统一意见|同意采用)\s*[:：]?\s*/u,
      '',
    ),
  );
  return cleaned.length >= 2 ? cleaned : cleanSentence(sentence);
}

function usableOwner(candidate: string) {
  const value = candidate.trim();
  if (
    !value ||
    genericOwners.has(value) ||
    /\d/.test(value) ||
    /(?:月底|月初|月|日|号|年|季度|周[一二三四五六日天])/.test(value)
  ) {
    return '';
  }
  return value;
}

function ownerFromText(value: string, speaker: string) {
  for (const pattern of ownerPatterns) {
    const candidate = pattern.exec(value)?.[1];
    if (candidate) {
      const owner = usableOwner(candidate);
      if (owner) return owner;
    }
  }
  return firstPersonAction.test(value) ? speaker : '';
}

function dueFromText(value: string) {
  for (const pattern of duePatterns) {
    const match = pattern.exec(value);
    if (match?.[1]) return match[1];
  }
  return '';
}

function actionTitle(sentence: string, owner: string) {
  let title = cleanSentence(sentence);
  title = title.replace(/^(?:请|由|让)\s*/u, '');
  if (owner && title.startsWith(owner)) {
    title = title.slice(owner.length).replace(/^[\s:：,，]*/u, '');
  }
  title = title.replace(/^(?:我这边|我们|我|本人|这边)\s*(?:来|负责|跟进|落实|处理)?\s*/u, '');
  title = title.replace(/^(?:负责|来|跟进|落实|处理)\s*/u, '');
  return title || cleanSentence(sentence);
}

function actionFromText(value: string, source: ParsedLine, explicit: boolean): ActionItem {
  const fields = value
    .split(/[|｜]/)
    .map((field) => field.trim())
    .filter(Boolean);
  const titleSource = fields[0] ?? value.trim();
  let owner = '';
  let due = '';

  if (explicit && fields.length > 1) {
    const second = fields[1] ?? '';
    const secondDue = dueFromText(second);
    if (secondDue) {
      due = secondDue;
    } else {
      const fallback = cleanSentence(second);
      owner =
        ownerFromText(second, source.speaker) ||
        usableOwner(fallback) ||
        (genericOwners.has(fallback) && source.speaker ? source.speaker : fallback);
    }
    if (fields[2]) due = fields.slice(2).join(' ') || due;
  }

  if (!owner) owner = ownerFromText(titleSource, source.speaker);
  if (!due) due = dueFromText(titleSource);

  const title = explicit ? cleanSentence(titleSource) : actionTitle(titleSource, owner);

  return {
    id: newId(),
    title: clip(title, MAX_ACTION_TITLE),
    owner: clip(owner, MAX_OWNER),
    due: clip(due, MAX_DUE),
    line: source.line,
  };
}

function normalizedKey(value: string) {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function dedupe<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>();
  const output: T[] = [];
  for (const item of items) {
    const value = key(item);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    output.push(item);
  }
  return output;
}

/**
 * Local, rule-based first pass. Every produced item points back to the input
 * line it came from; nothing leaves the browser and nothing is invented as a
 * transcription of audio.
 */
export function suggestNote(transcript: string): SuggestResult {
  const lines = parseTranscript(transcript);
  const topics: Topic[] = [];
  const decisions: Decision[] = [];
  const actions: ActionItem[] = [];

  for (const line of lines) {
    const topic = topicTag.exec(line.text);
    if (topic?.[1]) {
      const title = clip(cleanSentence(topic[1]), MAX_TOPIC_TITLE);
      if (title) topics.push({ id: newId(), title, line: line.line });
      continue;
    }

    const decision = decisionTag.exec(line.text);
    if (decision?.[1]) {
      const text = clip(cleanSentence(decision[1]), MAX_DECISION);
      if (text) decisions.push({ id: newId(), text, line: line.line });
      continue;
    }

    const action = actionTag.exec(line.text);
    if (action?.[1]) {
      const item = actionFromText(action[1], line, true);
      if (item.title) actions.push(item);
      continue;
    }

    const decisionSentence = cueSentence(line.text, hasDecisionCue);
    if (decisionSentence) {
      const text = clip(decisionText(decisionSentence), MAX_DECISION);
      if (text) decisions.push({ id: newId(), text, line: line.line });
    }

    const actionSentence = cueSentence(line.text, hasActionCue);
    if (actionSentence) {
      const item = actionFromText(actionSentence, line, false);
      if (item.title) actions.push(item);
    }
  }

  const uniqueTopics = dedupe(topics, (item) => normalizedKey(item.title));
  const uniqueDecisions = dedupe(decisions, (item) => normalizedKey(item.text));
  const uniqueActions = dedupe(
    actions,
    (item) =>
      `${normalizedKey(item.title)}|${normalizedKey(item.owner)}|${normalizedKey(item.due)}`,
  );

  return {
    topics: uniqueTopics.slice(0, MAX_TOPICS),
    decisions: uniqueDecisions.slice(0, MAX_DECISIONS),
    actions: uniqueActions.slice(0, MAX_ACTIONS),
    truncated:
      uniqueTopics.length > MAX_TOPICS ||
      uniqueDecisions.length > MAX_DECISIONS ||
      uniqueActions.length > MAX_ACTIONS,
  };
}

const corruptMessage = '无法读取已保存的会议纪要，请重新加载。';

function readItemId(value: unknown, ids: Set<string>) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value) || ids.has(value)) {
    throw new Error(corruptMessage);
  }
  ids.add(value);
  return value;
}

function readSourceLine(value: unknown, lineNumbers: Set<number>) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (value !== 0 && !lineNumbers.has(value))
  ) {
    throw new Error(corruptMessage);
  }
  return value;
}

export function decodeMeeting(data: Record<string, unknown>): MeetingNote {
  if (!Object.keys(data).length) return emptyMeeting();

  const { version, title, date, transcript, topics, decisions, actions } = data;
  if (
    version !== 1 ||
    !bounded(title, MAX_TITLE) ||
    typeof date !== 'string' ||
    (date !== '' && !isoDate(date)) ||
    typeof transcript !== 'string' ||
    transcript.length > MAX_TRANSCRIPT_CHARS ||
    transcript.split(/\r\n|\r|\n/).filter((line) => line.trim()).length > MAX_TRANSCRIPT_LINES ||
    !Array.isArray(topics) ||
    topics.length > MAX_TOPICS ||
    !Array.isArray(decisions) ||
    decisions.length > MAX_DECISIONS ||
    !Array.isArray(actions) ||
    actions.length > MAX_ACTIONS
  ) {
    throw new Error(corruptMessage);
  }

  const lineNumbers = new Set(parseTranscript(transcript).map((line) => line.line));
  const ids = new Set<string>();

  const readTopics: Topic[] = topics.map((item) => {
    if (!record(item)) throw new Error(corruptMessage);
    const title = item.title;
    if (!bounded(title, MAX_TOPIC_TITLE) || !title.trim()) {
      throw new Error(corruptMessage);
    }
    return {
      id: readItemId(item.id, ids),
      title,
      line: readSourceLine(item.line, lineNumbers),
    };
  });

  const readDecisions: Decision[] = decisions.map((item) => {
    if (!record(item)) throw new Error(corruptMessage);
    const text = item.text;
    if (!bounded(text, MAX_DECISION) || !text.trim()) {
      throw new Error(corruptMessage);
    }
    return {
      id: readItemId(item.id, ids),
      text,
      line: readSourceLine(item.line, lineNumbers),
    };
  });

  const readActions: ActionItem[] = actions.map((item) => {
    if (!record(item)) throw new Error(corruptMessage);
    const title = item.title;
    const owner = item.owner;
    const due = item.due;
    if (
      !bounded(title, MAX_ACTION_TITLE) ||
      !title.trim() ||
      !bounded(owner, MAX_OWNER) ||
      !bounded(due, MAX_DUE)
    ) {
      throw new Error(corruptMessage);
    }
    return {
      id: readItemId(item.id, ids),
      title,
      owner,
      due,
      line: readSourceLine(item.line, lineNumbers),
    };
  });

  return {
    version: 1,
    title,
    date,
    transcript,
    topics: readTopics,
    decisions: readDecisions,
    actions: readActions,
  };
}

function validSourceLine(line: number, lineNumbers: Set<number>) {
  return Number.isSafeInteger(line) && (line === 0 || lineNumbers.has(line));
}

/**
 * Normalises editable fields and reports every problem that would prevent a
 * save or export. The resulting note is also checked by decodeMeeting so the
 * bytes sent to the state API use exactly the same schema as the bytes read.
 */
export function reviewMeeting(draft: MeetingNote): ReviewResult {
  const transcript = draft.transcript.trim() ? draft.transcript : '';
  const note: MeetingNote = {
    version: 1,
    title: draft.title.trim(),
    date: draft.date,
    transcript,
    topics: draft.topics.map((item) => ({
      id: item.id,
      title: item.title.trim(),
      line: item.line,
    })),
    decisions: draft.decisions.map((item) => ({
      id: item.id,
      text: item.text.trim(),
      line: item.line,
    })),
    actions: draft.actions.map((item) => ({
      id: item.id,
      title: item.title.trim(),
      owner: item.owner.trim(),
      due: item.due.trim(),
      line: item.line,
    })),
  };
  const errors: Record<string, string> = {};

  if (!note.title) errors.title = '请输入会议标题。';
  if (note.date && !isoDate(note.date)) errors.date = '会议日期无效，请重新选择。';
  if (transcript) {
    const issue = transcriptIssue(transcript);
    if (issue) errors.transcript = issue;
  }
  if (!transcript && !note.topics.length && !note.decisions.length && !note.actions.length) {
    errors.note = '请导入文字稿，或手动添加至少一项议题、决定或行动项。';
  }
  if (note.topics.length > MAX_TOPICS) {
    errors.topics = `议题最多 ${MAX_TOPICS} 项，请先移除不需要的条目。`;
  }
  if (note.decisions.length > MAX_DECISIONS) {
    errors.decisions = `决定最多 ${MAX_DECISIONS} 项，请先移除不需要的条目。`;
  }
  if (note.actions.length > MAX_ACTIONS) {
    errors.actions = `行动项最多 ${MAX_ACTIONS} 项，请先移除不需要的条目。`;
  }

  const lineNumbers = new Set(parseTranscript(transcript).map((line) => line.line));

  for (const item of note.topics) {
    if (!item.title) {
      errors[`topic:${item.id}`] = '请填写议题标题。';
    } else if (item.title.length > MAX_TOPIC_TITLE) {
      errors[`topic:${item.id}`] = `议题标题不能超过 ${MAX_TOPIC_TITLE} 字。`;
    }
    if (!validSourceLine(item.line, lineNumbers)) {
      errors[`topic:${item.id}`] = '议题引用的原文行已不存在，请重新导入文字稿。';
    }
  }

  for (const item of note.decisions) {
    if (!item.text) {
      errors[`decision:${item.id}`] = '请填写决定内容。';
    } else if (item.text.length > MAX_DECISION) {
      errors[`decision:${item.id}`] = `决定内容不能超过 ${MAX_DECISION} 字。`;
    }
    if (!validSourceLine(item.line, lineNumbers)) {
      errors[`decision:${item.id}`] = '决定引用的原文行已不存在，请重新导入文字稿。';
    }
  }

  for (const item of note.actions) {
    if (!item.title) {
      errors[`action:${item.id}:title`] = '请填写行动项内容。';
    } else if (item.title.length > MAX_ACTION_TITLE) {
      errors[`action:${item.id}:title`] = `行动项内容不能超过 ${MAX_ACTION_TITLE} 字。`;
    }
    if (item.owner.length > MAX_OWNER) {
      errors[`action:${item.id}:owner`] = `负责人不能超过 ${MAX_OWNER} 字。`;
    }
    if (item.due.length > MAX_DUE) {
      errors[`action:${item.id}:due`] = `期限不能超过 ${MAX_DUE} 字。`;
    }
    if (!validSourceLine(item.line, lineNumbers)) {
      errors[`action:${item.id}:source`] = '行动项引用的原文行已不存在，请重新导入文字稿。';
    }
  }

  if (!Object.keys(errors).length) {
    try {
      decodeMeeting(note as unknown as Record<string, unknown>);
    } catch (error) {
      errors.payload = error instanceof Error ? error.message : corruptMessage;
    }
  }

  return { note, errors, valid: Object.keys(errors).length === 0 };
}

export function sourceLabel(line: ParsedLine) {
  const detail = [line.time, line.speaker].filter(Boolean).join(' · ');
  return `第 ${line.line} 行${detail ? ` · ${detail}` : ''}`;
}

export function meetingDateLabel(date: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const year = match?.[1];
  const month = match?.[2];
  const day = match?.[3];
  if (!year || !month || !day) return '';
  return `${year}年${Number(month)}月${Number(day)}日`;
}

export const sampleTranscript = `[00:00:06] 林岚：各位好，今天过一下十二月版本的上线准备。
议题：上线范围与时间
[00:01:12] 周启：我们确定移动端先开放给试点客户，桌面端放到下一批。
[00:01:40] 林岚：决定：12月10日上午十点开始灰度，先覆盖两个试点客户。
[00:02:05] 陈禾：客服培训材料还没有最终版。
[00:02:26] 林岚：待办：完成客服培训材料｜陈禾｜12月8日
[00:02:51] 周启：我这边负责灰度名单和回滚预案，12月9日前提交。
议题：风险与回退
[00:03:30] 陈禾：如果回归测试不通过，是否顺延？
[00:03:52] 林岚：结论：12月9日仍未通过回归测试，就顺延到12月12日。
[00:04:20] 周启：我负责在12月10日跟进试点客户的反馈。
[00:04:45] 林岚：好，今天的会就到这里。`;
