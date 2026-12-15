import { newId } from '../../shell/id';

export const PAPER_VERSION = 1;

export const MAX_TITLE = 160;
export const MAX_AUTHOR = 80;
export const MAX_KEYWORDS = 200;
export const MAX_ABSTRACT = 1600;
export const MAX_HEADING = 120;
export const MAX_PLAN = 400;
export const MAX_SECTION_BODY = 2400;
export const MAX_SECTIONS = 12;
export const MAX_SOURCES = 30;
export const MAX_REVISIONS = 4;
export const MAX_CITE_KEY = 32;
export const MAX_SOURCE_AUTHORS = 200;
export const MAX_SOURCE_TITLE = 300;
export const MAX_SOURCE_VENUE = 160;
export const MAX_SOURCE_URL = 500;
export const MAX_SOURCE_NOTE = 600;
export const MAX_YEAR_TEXT = 12;
export const MAX_REVISION_LABEL = 60;
export const MAX_ID = 80;
export const MAX_PERSISTED_BYTES = 220_000;

export type PaperSection = {
  id: string;
  heading: string;
  plan: string;
  content: string;
};

export type PaperSource = {
  id: string;
  citeKey: string;
  authors: string;
  year: string;
  title: string;
  venue: string;
  url: string;
  note: string;
};

export type PaperSnapshot = {
  id: string;
  label: string;
  savedAt: string;
  title: string;
  author: string;
  abstract: string;
  keywords: string;
  sections: PaperSection[];
};

export type Paper = {
  version: 1;
  title: string;
  author: string;
  abstract: string;
  keywords: string;
  sections: PaperSection[];
  sources: PaperSource[];
  revisions: PaperSnapshot[];
};

export type SourceUsage = { refs: number; sections: number };

export type BrokenCitation = {
  sectionId: string;
  sectionHeading: string;
  key: string;
};

export type PaperReview = {
  paper: Paper;
  errors: string[];
  warnings: string[];
  brokenCitations: BrokenCitation[];
  unusedSources: PaperSource[];
  citedKeys: string[];
  usage: Map<string, SourceUsage>;
  characterCount: number;
  canExport: boolean;
};

const citationPattern = /\[@([^[\]\r\n]{1,64})\]/g;
const citeKeyPattern = /^[A-Za-z][A-Za-z0-9._:-]{0,31}$/;
const yearPattern = /^(18|19|20|21)\d{2}$/;
const encoder = new TextEncoder();

export function emptyPaper(): Paper {
  return {
    version: PAPER_VERSION,
    title: '',
    author: '',
    abstract: '',
    keywords: '',
    sections: [],
    sources: [],
    revisions: [],
  };
}

export function newSection(): PaperSection {
  return { id: newId(), heading: '', plan: '', content: '' };
}

export function newSource(): PaperSource {
  return {
    id: newId(),
    citeKey: '',
    authors: '',
    year: '',
    title: '',
    venue: '',
    url: '',
    note: '',
  };
}

export function isCiteKey(value: string) {
  return citeKeyPattern.test(value);
}

export function isValidYear(value: string) {
  return yearPattern.test(value);
}

export function citedKeys(text: string): string[] {
  const keys: string[] = [];
  citationPattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = citationPattern.exec(text))) keys.push(match[1]!);
  return keys;
}

export function citationOrder(paper: Paper): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const section of paper.sections) {
    for (const key of citedKeys(section.content)) {
      if (seen.has(key)) continue;
      seen.add(key);
      order.push(key);
    }
  }
  return order;
}

export function sourceUsage(paper: Paper): Map<string, SourceUsage> {
  const usage = new Map<string, SourceUsage>();
  for (const section of paper.sections) {
    const seenInSection = new Set<string>();
    for (const key of citedKeys(section.content)) {
      const entry = usage.get(key) ?? { refs: 0, sections: 0 };
      entry.refs += 1;
      if (!seenInSection.has(key)) {
        seenInSection.add(key);
        entry.sections += 1;
      }
      usage.set(key, entry);
    }
  }
  return usage;
}

export function bodyCharacterCount(sections: PaperSection[]) {
  return sections.reduce(
    (sum, section) => sum + Array.from(section.content.replace(/\s+/g, '')).length,
    0,
  );
}

export function stripCitation(content: string, key: string) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return content.replace(new RegExp(`\\[@${escaped}\\]`, 'g'), '');
}

function normalizeSection(section: PaperSection): PaperSection {
  return {
    id: section.id,
    heading: section.heading.trim(),
    plan: section.plan.trim(),
    content: section.content.trim(),
  };
}

export function normalizeSource(source: PaperSource): PaperSource {
  return {
    id: source.id,
    citeKey: source.citeKey.trim(),
    authors: source.authors.trim(),
    year: source.year.trim(),
    title: source.title.trim(),
    venue: source.venue.trim(),
    url: source.url.trim(),
    note: source.note.trim(),
  };
}

function normalizeSnapshot(snapshot: PaperSnapshot): PaperSnapshot {
  return {
    id: snapshot.id,
    label: snapshot.label.trim(),
    savedAt: snapshot.savedAt,
    title: snapshot.title.trim(),
    author: snapshot.author.trim(),
    abstract: snapshot.abstract.trim(),
    keywords: snapshot.keywords.trim(),
    sections: snapshot.sections.map(normalizeSection),
  };
}

export function normalizePaper(draft: Paper): Paper {
  return {
    version: PAPER_VERSION,
    title: draft.title.trim(),
    author: draft.author.trim(),
    abstract: draft.abstract.trim(),
    keywords: draft.keywords.trim(),
    sections: draft.sections.map(normalizeSection),
    sources: draft.sources.map(normalizeSource),
    revisions: draft.revisions.map(normalizeSnapshot),
  };
}

export function draftFromPaper(paper: Paper): Paper {
  return {
    ...paper,
    sections: paper.sections.map((section) => ({ ...section })),
    sources: paper.sources.map((source) => ({ ...source })),
    revisions: paper.revisions.map((snapshot) => ({
      ...snapshot,
      sections: snapshot.sections.map((section) => ({ ...section })),
    })),
  };
}

export function validateNewSource(source: PaperSource, existing: PaperSource[]) {
  const errors: string[] = [];
  if (existing.length >= MAX_SOURCES) errors.push(`最多保存 ${MAX_SOURCES} 篇文献。`);
  if (!source.citeKey) {
    errors.push('请填写引用标记，正文中的 [@标记] 会据此对应文献。');
  } else if (!isCiteKey(source.citeKey)) {
    errors.push('引用标记需以字母开头，可包含字母、数字、下划线、点、冒号或连字符。');
  } else if (existing.some((entry) => entry.citeKey === source.citeKey)) {
    errors.push(`引用标记「${source.citeKey}」已被使用，请改用唯一标记。`);
  }
  if (!source.authors) errors.push('请填写文献作者。');
  if (!isValidYear(source.year)) errors.push('年份需为四位数字，例如 2024。');
  if (!source.title) errors.push('请填写文献标题。');
  return errors;
}

function isNonEmptySource(source: PaperSource) {
  return Boolean(
    source.citeKey ||
    source.authors ||
    source.year ||
    source.title ||
    source.venue ||
    source.url ||
    source.note,
  );
}

export function reviewPaper(draft: Paper): PaperReview {
  const paper = normalizePaper(draft);
  const errors: string[] = [];
  const warnings: string[] = [];
  const usage = sourceUsage(paper);
  const citedKeysInOrder = citationOrder(paper);
  const sourceKeys = new Set(paper.sources.map((source) => source.citeKey).filter(Boolean));
  const brokenCitations: BrokenCitation[] = [];

  if (!paper.title) errors.push('请填写论文题目后再导出。');
  if (!paper.sections.length) {
    errors.push('请至少添加一个章节后再导出。');
  } else if (!paper.sections.some((section) => section.content)) {
    errors.push('请至少写出一段章节正文后再导出。');
  }

  const keyCounts = new Map<string, number>();
  for (const source of paper.sources) {
    if (!source.citeKey) continue;
    keyCounts.set(source.citeKey, (keyCounts.get(source.citeKey) ?? 0) + 1);
  }
  for (const [key, count] of keyCounts) {
    if (count > 1) {
      errors.push(`引用标记「${key}」被 ${count} 篇文献重复使用，请改成唯一标记。`);
    }
  }

  paper.sources.forEach((source, index) => {
    if (!isNonEmptySource(source)) return;
    const label = source.citeKey ? `「${source.citeKey}」` : `第 ${index + 1} 篇`;
    if (!source.citeKey) {
      errors.push(`第 ${index + 1} 篇文献缺少引用标记。`);
    } else if (!isCiteKey(source.citeKey)) {
      errors.push(`文献${label}的引用标记格式不正确，需以字母开头。`);
    }
    if (!source.authors) errors.push(`文献${label}缺少作者。`);
    if (!isValidYear(source.year)) errors.push(`文献${label}的年份需为四位数字。`);
    if (!source.title) errors.push(`文献${label}缺少标题。`);
  });

  for (const section of paper.sections) {
    const seen = new Set<string>();
    for (const key of citedKeys(section.content)) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (!sourceKeys.has(key)) {
        brokenCitations.push({ sectionId: section.id, sectionHeading: section.heading, key });
      }
    }
  }
  if (brokenCitations.length) {
    errors.push(
      `正文中有 ${brokenCitations.length} 处引用找不到对应文献，请补录文献或移除引用后再导出。`,
    );
  }
  if (!citedKeysInOrder.length) {
    errors.push('请至少插入一条文献引用后再导出。');
  }

  const cited = new Set(citedKeysInOrder);
  const unusedSources = paper.sources.filter(
    (source) => isNonEmptySource(source) && source.citeKey && !cited.has(source.citeKey),
  );
  for (const source of unusedSources) {
    warnings.push(`文献「${source.citeKey}」尚未在正文引用，不会进入参考文献。`);
  }

  return {
    paper,
    errors,
    warnings,
    brokenCitations,
    unusedSources,
    citedKeys: citedKeysInOrder,
    usage,
    characterCount: bodyCharacterCount(paper.sections),
    canExport: errors.length === 0,
  };
}

export function addRevision(draft: Paper, label: string, now = new Date()): Paper | null {
  if (draft.revisions.length >= MAX_REVISIONS) return null;
  const paper = normalizePaper(draft);
  const revision: PaperSnapshot = {
    id: newId(),
    label: label.trim().slice(0, MAX_REVISION_LABEL) || `快照 ${draft.revisions.length + 1}`,
    savedAt: now.toISOString(),
    title: paper.title,
    author: paper.author,
    abstract: paper.abstract,
    keywords: paper.keywords,
    sections: paper.sections.map((section) => ({ ...section })),
  };
  return { ...draft, revisions: [revision, ...draft.revisions] };
}

export function restoreRevision(draft: Paper, revisionId: string): Paper | null {
  const revision = draft.revisions.find((entry) => entry.id === revisionId);
  if (!revision) return null;
  return {
    ...draft,
    title: revision.title,
    author: revision.author,
    abstract: revision.abstract,
    keywords: revision.keywords,
    sections: revision.sections.map((section) => ({ ...section })),
  };
}

export function removeRevision(draft: Paper, revisionId: string): Paper {
  return { ...draft, revisions: draft.revisions.filter((entry) => entry.id !== revisionId) };
}

export function formatRevisionTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function paperByteLength(paper: Paper) {
  return encoder.encode(JSON.stringify(paper)).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function supportedTimestamp(value: string) {
  return value.length > 0 && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function invalidPaper(): never {
  throw new Error('无法读取此版本的论文数据，请重新加载。');
}

function readSection(value: unknown): PaperSection {
  if (!isRecord(value)) invalidPaper();
  const { id, heading, plan, content } = value;
  if (
    typeof id !== 'string' ||
    typeof heading !== 'string' ||
    typeof plan !== 'string' ||
    typeof content !== 'string'
  ) {
    invalidPaper();
  }
  if (
    !id ||
    id.length > MAX_ID ||
    heading.length > MAX_HEADING ||
    plan.length > MAX_PLAN ||
    content.length > MAX_SECTION_BODY
  ) {
    invalidPaper();
  }
  return { id, heading, plan, content };
}

function readSource(value: unknown): PaperSource {
  if (!isRecord(value)) invalidPaper();
  const { id, citeKey, authors, year, title, venue, url, note } = value;
  if (
    typeof id !== 'string' ||
    typeof citeKey !== 'string' ||
    typeof authors !== 'string' ||
    typeof year !== 'string' ||
    typeof title !== 'string' ||
    typeof venue !== 'string' ||
    typeof url !== 'string' ||
    typeof note !== 'string'
  ) {
    invalidPaper();
  }
  if (
    !id ||
    id.length > MAX_ID ||
    citeKey.length > MAX_CITE_KEY ||
    authors.length > MAX_SOURCE_AUTHORS ||
    year.length > MAX_YEAR_TEXT ||
    title.length > MAX_SOURCE_TITLE ||
    venue.length > MAX_SOURCE_VENUE ||
    url.length > MAX_SOURCE_URL ||
    note.length > MAX_SOURCE_NOTE
  ) {
    invalidPaper();
  }
  return { id, citeKey, authors, year, title, venue, url, note };
}

function readSnapshot(value: unknown): PaperSnapshot {
  if (!isRecord(value)) invalidPaper();
  const { id, label, savedAt, title, author, abstract, keywords, sections } = value;
  if (
    typeof id !== 'string' ||
    typeof label !== 'string' ||
    typeof savedAt !== 'string' ||
    typeof title !== 'string' ||
    typeof author !== 'string' ||
    typeof abstract !== 'string' ||
    typeof keywords !== 'string' ||
    !Array.isArray(sections)
  ) {
    invalidPaper();
  }
  if (
    !id ||
    id.length > MAX_ID ||
    !label ||
    label.length > MAX_REVISION_LABEL ||
    !supportedTimestamp(savedAt) ||
    title.length > MAX_TITLE ||
    author.length > MAX_AUTHOR ||
    abstract.length > MAX_ABSTRACT ||
    keywords.length > MAX_KEYWORDS ||
    sections.length > MAX_SECTIONS
  ) {
    invalidPaper();
  }
  const read = sections.map(readSection);
  if (new Set(read.map((section) => section.id)).size !== read.length) invalidPaper();
  return { id, label, savedAt, title, author, abstract, keywords, sections: read };
}

function uniqueIds(entries: { id: string }[]) {
  return new Set(entries.map((entry) => entry.id)).size === entries.length;
}

export function decodePaper(data: Record<string, unknown>): Paper {
  if (!Object.keys(data).length) return emptyPaper();
  const { version, title, author, abstract, keywords, sections, sources, revisions } = data;
  if (version !== PAPER_VERSION) invalidPaper();
  if (
    typeof title !== 'string' ||
    typeof author !== 'string' ||
    typeof abstract !== 'string' ||
    typeof keywords !== 'string' ||
    !Array.isArray(sections) ||
    !Array.isArray(sources) ||
    !Array.isArray(revisions)
  ) {
    invalidPaper();
  }
  if (
    title.length > MAX_TITLE ||
    author.length > MAX_AUTHOR ||
    abstract.length > MAX_ABSTRACT ||
    keywords.length > MAX_KEYWORDS ||
    sections.length > MAX_SECTIONS ||
    sources.length > MAX_SOURCES ||
    revisions.length > MAX_REVISIONS
  ) {
    invalidPaper();
  }
  const readSections = sections.map(readSection);
  const readSources = sources.map(readSource);
  const readRevisions = revisions.map(readSnapshot);
  if (
    !uniqueIds(readSections) ||
    !uniqueIds(readSources) ||
    !uniqueIds(readRevisions) ||
    !readRevisions.every((revision) => uniqueIds(revision.sections))
  ) {
    invalidPaper();
  }
  const paper: Paper = {
    version: PAPER_VERSION,
    title,
    author,
    abstract,
    keywords,
    sections: readSections,
    sources: readSources,
    revisions: readRevisions,
  };
  if (paperByteLength(paper) > MAX_PERSISTED_BYTES) {
    throw new Error('当前论文数据超过 220 KiB 上限，请精简正文，或删除部分版本快照后再试。');
  }
  return paper;
}
