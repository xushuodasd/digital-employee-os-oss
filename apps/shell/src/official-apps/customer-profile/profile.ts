import {
  bounded,
  isSource,
  record,
  sourceLines,
  sourceLimit,
  type TextSource,
} from '../text-evidence/source';

export const MAX_TITLE = 80;
export const MAX_CUSTOMER = 80;
export const MAX_SUMMARY = 2000;
export const MAX_RISK = 1200;
export const MAX_FOLLOW_UP = 800;
export const MAX_NOTE = 280;
export const MAX_CONFLICT_NOTE = 240;
export const MAX_ANNOTATIONS = 200;

export const segmentLabels = {
  need: '需求',
  signal: '购买信号',
  unknown: '待确认',
} as const;

export type Segment = keyof typeof segmentLabels;
export const segmentOrder: Segment[] = ['need', 'signal', 'unknown'];

export type Conversation = TextSource;

export type Annotation = {
  id: string;
  sourceId: string;
  /** 1-based line number in the original conversation text. */
  line: number;
  segment: Segment;
  note: string;
  conflict: boolean;
  conflictNote: string;
};

export type Profile = {
  version: 1;
  customer: string;
  summary: string;
  risk: string;
  followUp: string;
  conversations: Conversation[];
  annotations: Annotation[];
};

type ReviewField = 'customer' | 'summary' | 'conversations' | 'annotations';
export type ReviewErrors = Partial<Record<ReviewField, string>>;

export function emptyProfile(): Profile {
  return {
    version: 1,
    customer: '',
    summary: '',
    risk: '',
    followUp: '',
    conversations: [],
    annotations: [],
  };
}

function segmentOf(value: unknown): value is Segment {
  return typeof value === 'string' && value in segmentLabels;
}

function annotationId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

function isAnnotation(value: unknown): value is Annotation {
  if (!record(value)) return false;
  const { id, sourceId, line, segment, note, conflict, conflictNote } = value;
  if (
    !annotationId(id) ||
    !annotationId(sourceId) ||
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    !segmentOf(segment) ||
    !bounded(note, MAX_NOTE) ||
    !note.trim() ||
    typeof conflict !== 'boolean' ||
    !bounded(conflictNote, MAX_CONFLICT_NOTE)
  ) {
    return false;
  }
  return conflict ? Boolean(conflictNote.trim()) : conflictNote === '';
}

function decodeConversations(value: unknown): Conversation[] | null {
  if (!Array.isArray(value) || value.length > sourceLimit || !value.every(isSource)) {
    return null;
  }
  const sources = value as Conversation[];
  if (new Set(sources.map((item) => item.id)).size !== sources.length) return null;
  return sources.map(({ id, title, body }) => ({ id, title, body }));
}

function decodeAnnotations(value: unknown, sources: Conversation[]): Annotation[] | null {
  if (!Array.isArray(value) || value.length > MAX_ANNOTATIONS || !value.every(isAnnotation)) {
    return null;
  }
  const items = value as Annotation[];
  if (new Set(items.map((item) => item.id)).size !== items.length) return null;
  const linesBySource = new Map(
    sources.map((item) => [
      item.id,
      new Set(sourceLines(item).map((sourceLine) => sourceLine.line)),
    ]),
  );
  if (items.some((item) => !linesBySource.get(item.sourceId)?.has(item.line))) return null;
  return items.map(({ id, sourceId, line, segment, note, conflict, conflictNote }) => ({
    id,
    sourceId,
    line,
    segment,
    note,
    conflict,
    conflictNote,
  }));
}

/** Validates the full persisted payload; the same decoder guards saves. */
export function decodeProfile(data: Record<string, unknown>): Profile {
  if (!Object.keys(data).length) return emptyProfile();
  const { version, customer, summary, risk, followUp, conversations, annotations } = data;
  if (
    version !== 1 ||
    !bounded(customer, MAX_CUSTOMER) ||
    !bounded(summary, MAX_SUMMARY) ||
    !bounded(risk, MAX_RISK) ||
    !bounded(followUp, MAX_FOLLOW_UP)
  ) {
    throw new Error('无法读取此版本的客户画像，请重新加载。');
  }
  const sources = decodeConversations(conversations);
  const items = sources ? decodeAnnotations(annotations, sources) : null;
  if (!sources || !items) {
    throw new Error('无法读取此版本的客户画像，请重新加载。');
  }

  return {
    version: 1,
    customer,
    summary,
    risk,
    followUp,
    conversations: sources,
    annotations: items,
  };
}

export function reviewProfile(draft: Profile): {
  profile: Profile;
  errors: ReviewErrors;
  valid: boolean;
} {
  const errors: ReviewErrors = {};
  const profile: Profile = {
    version: 1,
    customer: draft.customer.trim(),
    summary: draft.summary.trim(),
    risk: draft.risk.trim(),
    followUp: draft.followUp.trim(),
    conversations: draft.conversations.map((item) => ({ ...item, title: item.title.trim() })),
    annotations: draft.annotations.map((item) => ({
      ...item,
      note: item.note.trim(),
      conflictNote: item.conflict ? item.conflictNote.trim() : '',
    })),
  };

  if (!profile.customer) errors.customer = '请填写客户或项目名称。';
  if (!profile.conversations.length) errors.conversations = '请先添加至少一段客户会话。';
  if (!profile.summary) errors.summary = '请填写画像摘要，只写标注能支持的结论。';
  if (!profile.annotations.some((item) => !item.conflict)) {
    errors.annotations = '至少添加一条带原文出处的需求、购买信号或待确认标注。';
  }

  const linesBySource = new Map(
    profile.conversations.map((item) => [
      item.id,
      new Set(sourceLines(item).map((sourceLine) => sourceLine.line)),
    ]),
  );
  const brokenEvidence = profile.annotations.some(
    (item) =>
      !item.note.trim() ||
      (item.conflict && !item.conflictNote.trim()) ||
      !linesBySource.get(item.sourceId)?.has(item.line),
  );
  if (brokenEvidence) {
    errors.annotations = '有标注缺少依据说明、冲突点或有效原文行，请检查后重试。';
  }

  return { profile, errors, valid: !Object.keys(errors).length };
}

/** Finds the source line and title an annotation cites. */
export function evidenceAt(
  conversations: Conversation[],
  sourceId: string,
  line: number,
): { title: string; text: string } | null {
  const conversation = conversations.find((item) => item.id === sourceId);
  if (!conversation) return null;
  const sourceLine = sourceLines(conversation).find((item) => item.line === line);
  return sourceLine ? { title: conversation.title, text: sourceLine.text } : null;
}
