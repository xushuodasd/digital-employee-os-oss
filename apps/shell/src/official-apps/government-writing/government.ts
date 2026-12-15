import { newId } from '../../shell/id';

export const MAX_TITLE = 100;
export const MAX_UNIT = 80;
export const MAX_SOURCE = 4500;
export const MAX_BODY = 5000;
export const MAX_ANNOTATION_QUOTE = 100;
export const MAX_ANNOTATION_NOTE = 240;
export const MAX_ANNOTATIONS = 10;
export const MAX_REVISIONS = 8;
export const MAX_REVISION_NOTE = 100;
export const MAX_REVIEW_NOTE = 1500;

export const genreOptions = [
  { id: 'notice', label: '通知', hint: '部署工作或告知事项' },
  { id: 'request', label: '请示', hint: '向上级请示事项' },
  { id: 'minutes', label: '纪要', hint: '记录会议议定事项' },
] as const;

export type Genre = (typeof genreOptions)[number]['id'];

export const genreLabels: Record<Genre, string> = {
  notice: '通知',
  request: '请示',
  minutes: '纪要',
};

export type Annotation = {
  id: string;
  quote: string;
  note: string;
  resolved: boolean;
};

/**
 * A saved version stores the elements and body that were current at save time.
 * Source material is kept once on the live document so eight snapshots stay
 * comfortably below the 256 KiB application-state limit.
 */
export type Revision = {
  id: string;
  number: number;
  savedAt: string;
  note: string;
  genre: Genre;
  title: string;
  unit: string;
  issueDate: string;
  body: string;
};

export type GovernmentDocument = {
  version: 1;
  genre: Genre;
  title: string;
  unit: string;
  issueDate: string;
  source: string;
  body: string;
  annotations: Annotation[];
  reviewNote: string;
  revisions: Revision[];
};

export type ReviewCheck = {
  id: string;
  label: string;
  status: 'ready' | 'todo';
  detail: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isGenre(value: unknown): value is Genre {
  return genreOptions.some((option) => option.id === value);
}

function bounded(value: unknown, max: number, optional = false): value is string {
  return typeof value === 'string' && value.length <= max && (optional || value.trim().length > 0);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  if (year < 1900 || year > 2200) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function isAnnotation(value: unknown): value is Annotation {
  if (!isRecord(value)) return false;
  const { id, quote, note, resolved } = value;
  return (
    typeof id === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(id) &&
    bounded(quote, MAX_ANNOTATION_QUOTE, true) &&
    bounded(note, MAX_ANNOTATION_NOTE) &&
    typeof resolved === 'boolean'
  );
}

function isRevision(value: unknown): value is Revision {
  if (!isRecord(value)) return false;
  const { id, number, savedAt, note, genre, title, unit, issueDate, body } = value;
  return (
    typeof id === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(id) &&
    typeof number === 'number' &&
    Number.isSafeInteger(number) &&
    number >= 1 &&
    number <= 99_999 &&
    isTimestamp(savedAt) &&
    bounded(note, MAX_REVISION_NOTE, true) &&
    isGenre(genre) &&
    bounded(title, MAX_TITLE) &&
    bounded(unit, MAX_UNIT) &&
    isIsoDate(issueDate) &&
    bounded(body, MAX_BODY)
  );
}

function isAnnotationList(value: unknown): value is Annotation[] {
  if (!Array.isArray(value) || value.length > MAX_ANNOTATIONS) return false;
  const items: unknown[] = value;
  if (!items.every(isAnnotation)) return false;
  const annotations = items as Annotation[];
  return new Set(annotations.map((annotation) => annotation.id)).size === annotations.length;
}

function isRevisionList(value: unknown): value is Revision[] {
  if (!Array.isArray(value) || value.length > MAX_REVISIONS) return false;
  const items: unknown[] = value;
  if (!items.every(isRevision)) return false;
  const revisions = items as Revision[];
  if (new Set(revisions.map((revision) => revision.id)).size !== revisions.length) return false;
  return revisions.every(
    (revision, index) => index === 0 || revision.number > revisions[index - 1]!.number,
  );
}

export function emptyDocument(): GovernmentDocument {
  return {
    version: 1,
    genre: 'notice',
    title: '',
    unit: '',
    issueDate: '',
    source: '',
    body: '',
    annotations: [],
    reviewNote: '',
    revisions: [],
  };
}

export function decodeGovernment(data: unknown): GovernmentDocument {
  if (!isRecord(data) || !Object.keys(data).length) return emptyDocument();
  const {
    version,
    genre,
    title,
    unit,
    issueDate,
    source,
    body,
    annotations,
    reviewNote,
    revisions,
  } = data;
  if (
    version !== 1 ||
    !isGenre(genre) ||
    !bounded(title, MAX_TITLE) ||
    !bounded(unit, MAX_UNIT) ||
    !isIsoDate(issueDate) ||
    !bounded(source, MAX_SOURCE) ||
    !bounded(body, MAX_BODY) ||
    !isAnnotationList(annotations) ||
    !bounded(reviewNote, MAX_REVIEW_NOTE, true) ||
    !isRevisionList(revisions)
  ) {
    throw new Error('无法读取已保存的公文，请重新加载。');
  }
  return {
    version: 1,
    genre,
    title,
    unit,
    issueDate,
    source,
    body,
    annotations: annotations.map(({ id, quote, note, resolved }) => ({
      id,
      quote,
      note,
      resolved,
    })),
    reviewNote,
    revisions: revisions.map(
      ({ id, number, savedAt, note, genre, title, unit, issueDate, body }) => ({
        id,
        number,
        savedAt,
        note,
        genre,
        title,
        unit,
        issueDate,
        body,
      }),
    ),
  };
}

export function composeDraft(genre: Genre, source: string): string {
  const material = source
    .split(/\r\n|\r|\n/)
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!material) return '';

  const template: Record<Genre, (material: string) => string> = {
    notice: (material) =>
      `现将有关事项通知如下：\n\n${material}\n\n请结合本单位实际抓好落实，执行中的问题及时反馈。\n\n特此通知。`,
    request: (material) => `现将有关情况请示如下：\n\n${material}\n\n以上请示，妥否，请批示。`,
    minutes: (material) =>
      `会议议定事项如下：\n\n${material}\n\n请各责任单位按照会议议定事项推进落实，并及时反馈办理情况。`,
  };

  return template[genre](material).slice(0, MAX_BODY).trimEnd();
}

export function prepareDocument(draft: GovernmentDocument) {
  const title = draft.title.trim();
  const unit = draft.unit.trim();
  const issueDate = draft.issueDate.trim();
  const source = draft.source.trim();
  const body = draft.body.trim();
  const reviewNote = draft.reviewNote.trim();
  const annotations = draft.annotations.map((annotation) => ({
    ...annotation,
    quote: annotation.quote.trim(),
    note: annotation.note.trim(),
  }));
  const revisions = draft.revisions.slice(-MAX_REVISIONS).map((revision) => ({ ...revision }));
  const errors: Record<string, string> = {};

  if (!title) errors.title = '请填写公文标题。';
  else if (title.length > MAX_TITLE) errors.title = `公文标题不能超过 ${MAX_TITLE} 字。`;
  if (!unit) errors.unit = '请填写责任单位。';
  else if (unit.length > MAX_UNIT) errors.unit = `责任单位不能超过 ${MAX_UNIT} 字。`;
  if (!isIsoDate(issueDate)) errors.issueDate = '请选择有效的成文日期。';
  if (!source) errors.source = '请填写正文来源与素材。';
  else if (source.length > MAX_SOURCE) errors.source = `正文来源不能超过 ${MAX_SOURCE} 字。`;
  if (!body) errors.body = '请填写公文正文。';
  else if (body.length > MAX_BODY) errors.body = `公文正文不能超过 ${MAX_BODY} 字。`;
  if (annotations.length > MAX_ANNOTATIONS) {
    errors.annotations = `核稿意见最多保留 ${MAX_ANNOTATIONS} 条。`;
  }
  for (const [index, annotation] of annotations.entries()) {
    if (!annotation.note)
      errors[`annotation:${annotation.id}`] = `第 ${index + 1} 条核稿意见缺少内容。`;
    else if (annotation.note.length > MAX_ANNOTATION_NOTE) {
      errors[`annotation:${annotation.id}`] =
        `第 ${index + 1} 条核稿意见超过 ${MAX_ANNOTATION_NOTE} 字。`;
    }
    if (annotation.quote.length > MAX_ANNOTATION_QUOTE) {
      errors[`annotation:${annotation.id}`] =
        `第 ${index + 1} 条引用片段超过 ${MAX_ANNOTATION_QUOTE} 字。`;
    }
  }
  if (reviewNote.length > MAX_REVIEW_NOTE) {
    errors.reviewNote = `审阅反馈不能超过 ${MAX_REVIEW_NOTE} 字。`;
  }

  const document: GovernmentDocument = {
    version: 1,
    genre: draft.genre,
    title,
    unit,
    issueDate,
    source,
    body,
    annotations,
    reviewNote,
    revisions,
  };

  if (Object.keys(errors).length) return { document, errors, valid: false };

  try {
    // The persisted payload is validated by the same decoder that reads it back.
    return { document: decodeGovernment(document), errors, valid: true };
  } catch {
    return {
      document,
      errors: { form: '内容未通过保存校验，请检查要素与长度。' },
      valid: false,
    };
  }
}

export function withRevision(
  document: GovernmentDocument,
  note: string,
  now = new Date(),
): GovernmentDocument {
  const number =
    document.revisions.reduce((max, revision) => Math.max(max, revision.number), 0) + 1;
  const revision: Revision = {
    id: newId(),
    number,
    savedAt: now.toISOString(),
    note: note.trim().slice(0, MAX_REVISION_NOTE),
    genre: document.genre,
    title: document.title,
    unit: document.unit,
    issueDate: document.issueDate,
    body: document.body,
  };
  return {
    ...document,
    revisions: [...document.revisions, revision].slice(-MAX_REVISIONS),
  };
}

export function restoreRevision(
  document: GovernmentDocument,
  revision: Revision,
): GovernmentDocument {
  return {
    ...document,
    genre: revision.genre,
    title: revision.title,
    unit: revision.unit,
    issueDate: revision.issueDate,
    body: revision.body,
  };
}

const structureRules: Record<Genre, { pattern: RegExp; ready: string; todo: string }> = {
  notice: {
    pattern: /通知如下|特此通知/,
    ready: '已包含“通知如下”或“特此通知”等结构用语。',
    todo: '通知正文通常写明“通知如下”，并以“特此通知”收束。',
  },
  request: {
    pattern: /请示如下|请批示/,
    ready: '已包含“请示如下”或“请批示”等结构用语。',
    todo: '请示正文通常写明请示事项，并以“妥否，请批示”收束。',
  },
  minutes: {
    pattern: /议定事项|会议/,
    ready: '已包含会议或议定事项的表述。',
    todo: '纪要正文通常写明会议议定事项及落实要求。',
  },
};

export function reviewChecks(document: GovernmentDocument): ReviewCheck[] {
  const complete = Boolean(
    document.title && document.unit && isIsoDate(document.issueDate) && document.source,
  );
  const rule = structureRules[document.genre];
  const unresolved = document.annotations.filter((annotation) => !annotation.resolved).length;

  return [
    {
      id: 'ingredients',
      label: '要素完整',
      status: complete ? 'ready' : 'todo',
      detail: complete
        ? '标题、责任单位、成文日期和正文来源均已填写。'
        : '标题、责任单位、成文日期和正文来源需填写完整。',
    },
    {
      id: 'body',
      label: '正文起草',
      status: document.body ? 'ready' : 'todo',
      detail: document.body
        ? `正文共 ${document.body.length} 字，可在左侧继续修改。`
        : '尚未起草正文，可先填写来源并生成模板初稿。',
    },
    {
      id: 'structure',
      label: '文种结构',
      status: document.body && rule.pattern.test(document.body) ? 'ready' : 'todo',
      detail: document.body
        ? rule.pattern.test(document.body)
          ? rule.ready
          : rule.todo
        : rule.todo,
    },
    {
      id: 'annotations',
      label: '核稿意见',
      status: document.annotations.length && !unresolved ? 'ready' : 'todo',
      detail: !document.annotations.length
        ? '尚未添加具体核稿意见，可在下方记录。'
        : unresolved
          ? `还有 ${unresolved} 条核稿意见未标记处理。`
          : '核稿意见均已标记处理。',
    },
    {
      id: 'review',
      label: '审阅反馈',
      status: document.reviewNote ? 'ready' : 'todo',
      detail: document.reviewNote
        ? '已记录审阅反馈。'
        : '尚未记录整体审阅反馈，审批请按本单位流程办理。',
    },
  ];
}
