import { bodyLimit, record } from '../text-evidence/source';
import { MAX_TITLE } from './profile';

export const MAX_FILE_BYTES = 64 * 1024;

const textExtensions = new Set(['txt', 'md', 'markdown', 'csv', 'log']);

export type ImportedConversation = { title: string; body: string };
export type ParseResult = { conversations: ImportedConversation[]; error?: string };

function baseTitle(name: string) {
  const base = name.replace(/\.[^.]+$/, '').trim();
  return (base || '导入会话').slice(0, MAX_TITLE);
}

function numberedTitle(fallback: string, index: number) {
  const suffix = ` ${index + 1}`;
  return fallback.slice(0, MAX_TITLE - suffix.length) + suffix;
}

function oneConversation(title: string, body: string): ParseResult {
  if (!body.trim()) return { conversations: [], error: '内容为空。' };
  if (body.length > bodyLimit) {
    return { conversations: [], error: `正文超过 ${bodyLimit} 字符，请拆分后导入。` };
  }
  return { conversations: [{ title, body }] };
}

function entryConversation(value: unknown, fallback: string): ImportedConversation | string {
  if (typeof value === 'string') {
    if (!value.trim()) return '内容为空。';
    if (value.length > bodyLimit) return `正文超过 ${bodyLimit} 字符。`;
    return { title: fallback, body: value };
  }
  if (!record(value)) return '需为文本或 { title, body } 对象。';

  const { body, title } = value;
  if (typeof body !== 'string') return '缺少 body 文本。';
  if (!body.trim()) return 'body 内容为空。';
  if (body.length > bodyLimit) return `正文超过 ${bodyLimit} 字符。`;

  const normalizedTitle = typeof title === 'string' && title.trim() ? title.trim() : fallback;
  if (normalizedTitle.length > MAX_TITLE) return `标题超过 ${MAX_TITLE} 字。`;
  return { title: normalizedTitle, body };
}

function parseJson(name: string, text: string): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { conversations: [], error: 'JSON 无法解析。' };
  }

  const fallback = baseTitle(name);
  let entries: unknown[];
  if (Array.isArray(value)) {
    entries = value;
  } else if (record(value) && Array.isArray(value.conversations)) {
    entries = value.conversations;
  } else if (record(value) && typeof value.body === 'string') {
    entries = [value];
  } else {
    return {
      conversations: [],
      error: 'JSON 需为会话数组、{ title, body }，或含 conversations 数组的对象。',
    };
  }
  if (!entries.length) return { conversations: [], error: '未找到会话内容。' };

  const conversations: ImportedConversation[] = [];
  for (const [index, entry] of entries.entries()) {
    const title = entries.length === 1 ? fallback : numberedTitle(fallback, index);
    const parsed = entryConversation(entry, title);
    if (typeof parsed === 'string') {
      return { conversations: [], error: `第 ${index + 1} 段：${parsed}` };
    }
    conversations.push(parsed);
  }
  return { conversations };
}

/** Parses a local text file without changing the user's source text. */
export function parseConversationFile(name: string, text: string): ParseResult {
  const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  if (extension === 'json') return parseJson(name, text);
  if (!textExtensions.has(extension)) {
    return {
      conversations: [],
      error: '仅支持 .txt、.md、.csv、.log 或 .json 文件。',
    };
  }
  return oneConversation(baseTitle(name), text);
}
