export type TextSource = { id: string; title: string; body: string };
export type EvidenceLine = { sourceId: string; line: number; anchor: string; text: string };

export const sourceLimit = 12;
export const bodyLimit = 6500;

export function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

export function isSource(value: unknown): value is TextSource {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(value.id) &&
    bounded(value.title, 80) &&
    Boolean(value.title.trim()) &&
    bounded(value.body, bodyLimit) &&
    Boolean(value.body.trim())
  );
}

export function sourceLines(source: TextSource): EvidenceLine[] {
  return source.body.split(/\r\n|\r|\n/).flatMap((text, index) => {
    const line = index + 1;
    return text.trim()
      ? [{ sourceId: source.id, line, anchor: `${source.id}:${line}`, text: text.trim() }]
      : [];
  });
}

export function isoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function evidenceText(value: string) {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}
