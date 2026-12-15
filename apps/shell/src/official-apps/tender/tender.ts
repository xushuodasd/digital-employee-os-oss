import { newId } from '../../shell/id';
import { bounded, isoDate, record } from '../text-evidence/source';

export const MAX_SOURCES = 2;
export const MAX_SOURCE_CHARS = 12_000;
export const MAX_TITLE = 120;
export const MAX_SOURCE_TITLE = 120;
export const MAX_ITEMS = 120;
export const MAX_CRITERION = 500;
export const MAX_CITATION = 1_000;
export const MAX_RESPONSE = 800;
export const MAX_OWNER = 40;
export const MAX_NOTE = 400;
export const MAX_IMPORT_FILE_BYTES = 128 * 1024;
// The app state endpoint accepts up to 256 KiB. Leave room for JSON framing.
export const MAX_PAYLOAD_BYTES = 200 * 1024;

export type TenderCategory = 'qualification' | 'scoring';
export type EvidenceStatus = 'evidenced' | 'missing' | 'unknown';
export type TenderCitation = { sourceId: string; line: number; text: string };
export type TenderSource = { id: string; title: string; body: string };
export type TenderItem = {
  id: string;
  category: TenderCategory;
  criterion: string;
  citation: TenderCitation;
  evidenceStatus: EvidenceStatus;
  response: string;
  owner: string;
  dueDate: string;
  note: string;
};
export type Tender = {
  version: 1;
  title: string;
  sources: TenderSource[];
  items: TenderItem[];
};

export type TenderReview = {
  tender: Tender;
  errors: Record<string, string>;
  valid: boolean;
};

export type ImportResult = {
  source: TenderSource;
  items: TenderItem[];
  skippedLongLines: number;
  skippedItemLimit: number;
};

export class TenderImportError extends Error {}

export const categoryLabels: Record<TenderCategory, string> = {
  qualification: '资格',
  scoring: '评分',
};

export const evidenceLabels: Record<EvidenceStatus, string> = {
  evidenced: '已取证',
  missing: '缺证据',
  unknown: '无法确认',
};

const categories: TenderCategory[] = ['qualification', 'scoring'];
const evidenceStatuses: EvidenceStatus[] = ['evidenced', 'missing', 'unknown'];
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const lineBreak = /\r\n|\r|\n/;

const scoringPattern =
  /[评得加扣]分|分值|满分|权重|评审标准|技术分|商务分|价格分|\d+(?:\.\d+)?\s*分/;
const qualificationPattern =
  /资格|资质|营业执照|许可证|认证证书|体系认证|业绩|财务报表|财务状况|信用记录|社保证明|社会保险|纳税|完税|注册资本|履约保证金|投标保证金|法定代表人/;

export function emptyTender(): Tender {
  return { version: 1, title: '', sources: [], items: [] };
}

export function splitSourceLines(body: string): string[] {
  return body.split(lineBreak);
}

/**
 * Classifies a tender line only when the wording names a qualification or a
 * scoring rule. Headings and ordinary instructions stay unclassified so the
 * user decides them explicitly.
 */
export function classifyTenderClause(value: string): TenderCategory | null {
  const text = value.trim();
  if (!text) return null;
  if (/^第[一二三四五六七八九十百0-9]+[章节部分]/.test(text)) return null;
  if (text.length <= 20 && /(要求|标准|办法|说明|须知|条件)$/.test(text)) return null;
  if (scoringPattern.test(text)) return 'scoring';
  if (qualificationPattern.test(text)) return 'qualification';
  return null;
}

function clip(value: string, maximum: number) {
  return value.length > maximum ? `${value.slice(0, maximum - 1)}…` : value;
}

function firstContentLine(text: string) {
  for (const line of splitSourceLines(text)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

function criterionFromLine(text: string) {
  return clip(text.trim().replace(/\s+/g, ' '), MAX_CRITERION);
}

/** Builds one checklist entry that keeps the source line byte-for-byte. */
export function createTenderItem(
  category: TenderCategory,
  sourceId: string,
  line: number,
  sourceLine: string,
): TenderItem {
  return {
    id: newId(),
    category,
    criterion: criterionFromLine(sourceLine),
    citation: { sourceId, line, text: sourceLine },
    evidenceStatus: 'missing',
    response: '',
    owner: '',
    dueDate: '',
    note: '',
  };
}

export function readTenderMaterial(input: {
  text: string;
  title: string;
  remainingItems: number;
}): ImportResult {
  const bom = String.fromCharCode(0xfeff);
  const body = input.text.startsWith(bom) ? input.text.slice(1) : input.text;
  if (!body.trim()) throw new TenderImportError('请粘贴或选择含条款的招标材料。');
  if (body.length > MAX_SOURCE_CHARS) {
    throw new TenderImportError(
      `单份材料不能超过 ${MAX_SOURCE_CHARS.toLocaleString('zh-CN')} 字，请精简后重试。`,
    );
  }

  const title = input.title.trim();
  if (title.length > MAX_SOURCE_TITLE) {
    throw new TenderImportError(`材料标题不能超过 ${MAX_SOURCE_TITLE} 字，请缩短后重试。`);
  }

  const source: TenderSource = {
    id: newId(),
    title: title || clip(firstContentLine(body) || '招标材料', 60),
    body,
  };
  const capacity = Math.max(0, Math.min(input.remainingItems, MAX_ITEMS));
  const items: TenderItem[] = [];
  let skippedLongLines = 0;
  let skippedItemLimit = 0;

  for (const [index, line] of splitSourceLines(body).entries()) {
    const category = classifyTenderClause(line);
    if (!category) continue;
    if (line.length > MAX_CITATION) {
      skippedLongLines += 1;
      continue;
    }
    if (items.length >= capacity) {
      skippedItemLimit += 1;
      continue;
    }
    items.push(createTenderItem(category, source.id, index + 1, line));
  }

  return { source, items, skippedLongLines, skippedItemLimit };
}

export function reviewTender(draft: Tender): TenderReview {
  const errors: Record<string, string> = {};
  const title = draft.title.trim();
  const sources: TenderSource[] = draft.sources.map((source) => ({
    id: source.id,
    title: source.title.trim(),
    body: source.body,
  }));

  if (!title && sources.length) errors.title = '请输入清单标题。';
  if (!sources.length && draft.items.length) errors.sources = '请先导入至少一份招标材料。';
  if (sources.length > MAX_SOURCES) errors.sources = `最多导入 ${MAX_SOURCES} 份材料。`;
  if (new Set(sources.map((source) => source.id)).size !== sources.length) {
    errors.sources = '材料标识重复，请移除后重新导入。';
  }

  const linesBySource = new Map(
    sources.map((source): [string, string[]] => [source.id, splitSourceLines(source.body)]),
  );
  for (const source of sources) {
    if (!source.title) errors[`source:${source.id}`] = '材料标题不能为空。';
    if (!source.body.trim()) errors[`source:${source.id}`] = '材料原文不能为空。';
    if (source.body.length > MAX_SOURCE_CHARS) {
      errors[`source:${source.id}`] = `单份材料不能超过 ${MAX_SOURCE_CHARS} 字。`;
    }
  }

  if (draft.items.length > MAX_ITEMS) {
    errors.items = `响应清单最多 ${MAX_ITEMS} 条，请先移除不再处理的条款。`;
  }
  if (new Set(draft.items.map((item) => item.id)).size !== draft.items.length) {
    errors.items = '响应条款标识重复，请重新打开应用。';
  }
  if (
    new Set(draft.items.map((item) => `${item.citation.sourceId}:${item.citation.line}`)).size !==
    draft.items.length
  ) {
    errors.items = '同一行原文不能重复加入响应清单。';
  }

  const items: TenderItem[] = [];
  for (const [index, item] of draft.items.entries()) {
    const number = index + 1;
    const criterion = item.criterion.trim();
    const response = item.response.trim();
    const owner = item.owner.trim();
    const dueDate = item.dueDate.trim();
    const note = item.note.trim();
    const prefix = item.id + ':';

    if (!criterion) errors[prefix + 'criterion'] = `第 ${number} 条缺少响应事项。`;
    if (criterion.length > MAX_CRITERION) {
      errors[prefix + 'criterion'] = `第 ${number} 条的响应事项不能超过 ${MAX_CRITERION} 字。`;
    }
    if (item.citation.text.length > MAX_CITATION) {
      errors[prefix + 'citation'] = `第 ${number} 条的原文引用超过 ${MAX_CITATION} 字。`;
    }

    const lines = linesBySource.get(item.citation.sourceId);
    const sourceLine = lines?.[item.citation.line - 1];
    if (sourceLine === undefined || sourceLine !== item.citation.text) {
      errors[prefix + 'citation'] = `第 ${number} 条的原文引用已失效，请重新从材料中加入。`;
    }
    if (item.evidenceStatus === 'evidenced' && !response) {
      errors[prefix + 'response'] = `第 ${number} 条标记为已取证，请填写证据说明。`;
    }
    if (response.length > MAX_RESPONSE) {
      errors[prefix + 'response'] = `第 ${number} 条的证据说明不能超过 ${MAX_RESPONSE} 字。`;
    }
    if (owner.length > MAX_OWNER) {
      errors[prefix + 'owner'] = `第 ${number} 条的负责人不能超过 ${MAX_OWNER} 字。`;
    }
    if (dueDate && !isoDate(dueDate)) {
      errors[prefix + 'dueDate'] = `第 ${number} 条的截止日期无效。`;
    }
    if (note.length > MAX_NOTE) {
      errors[prefix + 'note'] = `第 ${number} 条的备注不能超过 ${MAX_NOTE} 字。`;
    }

    items.push({
      id: item.id,
      category: item.category,
      criterion,
      citation: {
        sourceId: item.citation.sourceId,
        line: item.citation.line,
        text: item.citation.text,
      },
      evidenceStatus: item.evidenceStatus,
      response,
      owner,
      dueDate,
      note,
    });
  }

  const tender: Tender = { version: 1, title, sources, items };
  return { tender, errors, valid: !Object.keys(errors).length };
}

/** Serialized size guard in bytes, measured the same way the API stores JSON. */
export function tenderPayloadBytes(tender: Tender) {
  return new TextEncoder().encode(JSON.stringify(tender)).byteLength;
}

function isCategory(value: unknown): value is TenderCategory {
  return typeof value === 'string' && categories.includes(value as TenderCategory);
}

function isEvidenceStatus(value: unknown): value is EvidenceStatus {
  return typeof value === 'string' && evidenceStatuses.includes(value as EvidenceStatus);
}

function isCitation(value: unknown): value is TenderCitation {
  return (
    record(value) &&
    typeof value.sourceId === 'string' &&
    idPattern.test(value.sourceId) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line >= 1 &&
    value.line <= MAX_SOURCE_CHARS &&
    bounded(value.text, MAX_CITATION) &&
    value.text.trim().length > 0
  );
}

function isSource(value: unknown): value is TenderSource {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    idPattern.test(value.id) &&
    bounded(value.title, MAX_SOURCE_TITLE) &&
    value.title.trim().length > 0 &&
    bounded(value.body, MAX_SOURCE_CHARS) &&
    value.body.trim().length > 0
  );
}

function isItem(value: unknown): value is TenderItem {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    idPattern.test(value.id) &&
    isCategory(value.category) &&
    bounded(value.criterion, MAX_CRITERION) &&
    value.criterion.trim().length > 0 &&
    isCitation(value.citation) &&
    isEvidenceStatus(value.evidenceStatus) &&
    bounded(value.response, MAX_RESPONSE) &&
    bounded(value.owner, MAX_OWNER) &&
    (value.dueDate === '' || isoDate(value.dueDate)) &&
    bounded(value.note, MAX_NOTE)
  );
}

/**
 * Decodes and validates a full persisted payload. Citation text must equal the
 * exact line in its source document, so saved evidence cannot silently drift.
 */
export function decodeTender(value: unknown): Tender {
  if (!record(value)) throw new Error('无法读取已保存的招标清单。');
  if (!Object.keys(value).length) return emptyTender();

  const { version, title, sources, items } = value;
  if (
    version !== 1 ||
    !bounded(title, MAX_TITLE) ||
    !Array.isArray(sources) ||
    sources.length > MAX_SOURCES ||
    !sources.every(isSource) ||
    new Set(sources.map((source) => source.id)).size !== sources.length ||
    !Array.isArray(items) ||
    items.length > MAX_ITEMS ||
    !items.every(isItem) ||
    new Set(items.map((item) => item.id)).size !== items.length ||
    new Set(items.map((item) => `${item.citation.sourceId}:${item.citation.line}`)).size !==
      items.length
  ) {
    throw new Error('无法读取此版本的招标清单，请重新加载。');
  }

  const linesBySource = new Map(
    sources.map((source): [string, string[]] => [source.id, splitSourceLines(source.body)]),
  );
  for (const item of items) {
    const source = sources.find((candidate) => candidate.id === item.citation.sourceId);
    const sourceLine = source ? linesBySource.get(source.id)?.[item.citation.line - 1] : undefined;
    if (sourceLine === undefined || sourceLine !== item.citation.text) {
      throw new Error('清单中的原文引用与材料不一致，请重新加载。');
    }
  }

  return {
    version: 1,
    title,
    sources: sources.map((source) => ({
      id: source.id,
      title: source.title,
      body: source.body,
    })),
    items: items.map((item) => ({
      id: item.id,
      category: item.category,
      criterion: item.criterion,
      citation: {
        sourceId: item.citation.sourceId,
        line: item.citation.line,
        text: item.citation.text,
      },
      evidenceStatus: item.evidenceStatus,
      response: item.response,
      owner: item.owner,
      dueDate: item.dueDate,
      note: item.note,
    })),
  };
}
