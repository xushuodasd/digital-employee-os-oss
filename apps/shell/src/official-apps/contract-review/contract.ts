import { bodyLimit, evidenceText, record } from '../text-evidence/source';

export const REVIEW_VERSION = 1;
export const MAX_TITLE = 80;
export const MAX_BODY = bodyLimit;
export const MAX_ACTION = 300;
export const MAX_CLAUSES = 160;
export const MAX_ENTRIES = MAX_CLAUSES * 2;

export type RiskLevel = 'none' | 'low' | 'medium' | 'high';
export type ReviewStatus = 'open' | 'confirmed' | 'skipped';
export type DiffKind = 'same' | 'changed' | 'removed' | 'added';
export type SpanKind = 'same' | 'removed' | 'added';

export type ContractVersion = { title: string; body: string };

export type ReviewEntry = {
  key: string;
  risk: RiskLevel;
  status: ReviewStatus;
  action: string;
};

export type ContractReview = {
  version: 1;
  base: ContractVersion;
  revised: ContractVersion;
  entries: ReviewEntry[];
};

export type ReviewDraft = {
  base: ContractVersion;
  revised: ContractVersion;
  entries: Record<string, ReviewEntry>;
};

export type Clause = {
  index: number;
  label: string;
  startLine: number;
  endLine: number;
  text: string;
  lines: { number: number; text: string }[];
};

export type DiffSpan = { kind: SpanKind; text: string };

export type Finding = {
  key: string;
  kind: DiffKind;
  base?: Clause;
  revised?: Clause;
  baseSpans: DiffSpan[];
  revisedSpans: DiffSpan[];
};

export type Comparison = {
  base: Clause[];
  revised: Clause[];
  findings: Finding[];
  error: string | null;
};

export const riskLabels: Record<RiskLevel, string> = {
  none: '未评估',
  low: '低',
  medium: '中',
  high: '高',
};

export const statusLabels: Record<ReviewStatus, string> = {
  open: '待复核',
  confirmed: '已确认',
  skipped: '暂不处理',
};

export const kindLabels: Record<DiffKind, string> = {
  same: '无文字差异',
  changed: '文字调整',
  removed: '条款删除',
  added: '条款新增',
};

export function emptyReview(): ContractReview {
  return {
    version: REVIEW_VERSION,
    base: { title: '', body: '' },
    revised: { title: '', body: '' },
    entries: [],
  };
}

export function openEntry(key: string): ReviewEntry {
  return { key, risk: 'none', status: 'open', action: '' };
}

export function draftFromReview(review: ContractReview): ReviewDraft {
  return {
    base: { title: review.base.title, body: review.base.body },
    revised: { title: review.revised.title, body: review.revised.body },
    entries: Object.fromEntries(review.entries.map((entry) => [entry.key, { ...entry }])) as Record<
      string,
      ReviewEntry
    >,
  };
}

export function reviewFromDraft(draft: ReviewDraft, findings: Finding[]): ContractReview {
  const entries: ReviewEntry[] = [];
  for (const finding of findings) {
    if (finding.kind === 'same') continue;
    const entry = draft.entries[finding.key];
    if (!entry) continue;
    const action = entry.action.trim();
    if (entry.risk === 'none' && entry.status === 'open' && !action) continue;
    entries.push({ key: entry.key, risk: entry.risk, status: entry.status, action });
  }
  return {
    version: REVIEW_VERSION,
    base: { title: draft.base.title.trim(), body: draft.base.body },
    revised: { title: draft.revised.title.trim(), body: draft.revised.body },
    entries,
  };
}

function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function isVersion(value: unknown): value is ContractVersion {
  return record(value) && bounded(value.title, MAX_TITLE) && bounded(value.body, MAX_BODY);
}

const entryKey = /^(?:b\d{1,3}|-):(?:r\d{1,3}|-)$/;

function isEntry(value: unknown): value is ReviewEntry {
  if (!record(value)) return false;
  const { key, risk, status, action } = value;
  return (
    typeof key === 'string' &&
    entryKey.test(key) &&
    key !== '-:-' &&
    (risk === 'none' || risk === 'low' || risk === 'medium' || risk === 'high') &&
    (status === 'open' || status === 'confirmed' || status === 'skipped') &&
    bounded(action, MAX_ACTION)
  );
}

const INVALID_REVIEW = '无法读取已保存的合同审阅记录，请重新加载。';

export function decodeContract(data: Record<string, unknown>): ContractReview {
  if (!Object.keys(data).length) return emptyReview();
  const { version, base, revised } = data;
  if (version !== REVIEW_VERSION) throw new Error(INVALID_REVIEW);
  if (!isVersion(base) || !isVersion(revised)) throw new Error(INVALID_REVIEW);
  const rawEntries = data.entries;
  if (!Array.isArray(rawEntries) || rawEntries.length > MAX_ENTRIES) {
    throw new Error(INVALID_REVIEW);
  }
  const entries: ReviewEntry[] = [];
  for (const entry of rawEntries) {
    if (!isEntry(entry)) throw new Error(INVALID_REVIEW);
    entries.push({
      key: entry.key,
      risk: entry.risk,
      status: entry.status,
      action: entry.action,
    });
  }
  if (new Set(entries.map((entry) => entry.key)).size !== entries.length) {
    throw new Error(INVALID_REVIEW);
  }
  return {
    version: REVIEW_VERSION,
    base: { title: base.title, body: base.body },
    revised: { title: revised.title, body: revised.body },
    entries,
  };
}

export type SourceLine = { number: number; text: string };
type RawBlock = { lines: SourceLine[]; heading: boolean };

const headingPatterns = [
  /^第\s*[0-9零〇一二三四五六七八九十百两]+\s*(?:编|章|节|条|款|项|部分)/,
  /^[一二三四五六七八九十]{1,3}[、.．]\s*/,
  /^[（(][一二三四五六七八九十\d]{1,3}[）)]\s*/,
  /^\d{1,3}(?:[、)]|[.．](?!\d))\s*/,
  /^#{1,6}\s+/,
];

function isHeadingLine(text: string) {
  const trimmed = text.trim();
  return trimmed.length > 0 && headingPatterns.some((pattern) => pattern.test(trimmed));
}

function trimEdges(lines: SourceLine[]): SourceLine[] {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start]?.text.trim()) start += 1;
  while (end > start && !lines[end - 1]?.text.trim()) end -= 1;
  return lines.slice(start, end);
}

function truncated(text: string, limit: number) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/**
 * Splits plain text into clause-sized blocks. Explicit clause headings start a
 * new block; without headings, blank-line paragraphs (or single lines) are
 * used. Returned text keeps the original line content and line numbers.
 */
export function segmentClauses(body: string): Clause[] {
  const source: SourceLine[] = body
    .split(/\r\n|\r|\n/)
    .map((text, index) => ({ number: index + 1, text }));
  if (!source.some((line) => line.text.trim())) return [];

  const blocks: RawBlock[] = [];
  const hasHeadings = source.some((line) => isHeadingLine(line.text));

  if (hasHeadings) {
    let current: SourceLine[] = [];
    let currentHeading = false;
    const flush = () => {
      const lines = trimEdges(current);
      if (lines.length) blocks.push({ lines, heading: currentHeading });
      current = [];
      currentHeading = false;
    };
    for (const line of source) {
      if (isHeadingLine(line.text)) {
        flush();
        current = [line];
        currentHeading = true;
      } else {
        current.push(line);
      }
    }
    flush();
  } else {
    let current: SourceLine[] = [];
    const flush = () => {
      const lines = trimEdges(current);
      if (lines.length) blocks.push({ lines, heading: false });
      current = [];
    };
    for (const line of source) {
      if (!line.text.trim()) flush();
      else current.push(line);
    }
    flush();

    const only = blocks[0];
    if (blocks.length === 1 && only && only.lines.length > 1) {
      blocks.length = 0;
      for (const line of only.lines) blocks.push({ lines: [line], heading: false });
    }
  }

  return blocks.map((block, index) => {
    const first = block.lines[0];
    const last = block.lines[block.lines.length - 1];
    if (!first || !last) throw new Error('无法读取条款内容。');
    const heading = block.heading ? first.text.trim().replace(/^#{1,6}\s*/, '') : '';
    return {
      index,
      label: heading ? truncated(heading, 56) : `第 ${index + 1} 段`,
      startLine: first.number,
      endLine: last.number,
      text: block.lines.map((line) => line.text).join('\n'),
      lines: block.lines.map((line) => ({ ...line })),
    };
  });
}

export function bodyLines(body: string): SourceLine[] {
  return body.split(/\r\n|\r|\n/).map((text, index) => ({ number: index + 1, text }));
}

export function contextLines(
  body: string,
  startLine: number,
  endLine: number,
  padding = 2,
): { start: number; end: number; lines: SourceLine[] } {
  const lines = bodyLines(body);
  const start = Math.max(1, startLine - padding);
  const end = Math.min(lines.length, endLine + padding);
  return {
    start,
    end,
    lines: lines.filter((line) => line.number >= start && line.number <= end),
  };
}

type AlignedRow = { base?: Clause; revised?: Clause };
type Move = 0 | 1 | 2; // 0: skip base, 1: skip revised, 2: pair

const PAIR_LIMIT = 250_000;

function similarity(left: string, right: string) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const grams = (text: string) => {
    const counts = new Map<string, number>();
    for (let index = 0; index < text.length - 1; index += 1) {
      const gram = text.slice(index, index + 2);
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
    }
    return counts;
  };
  const leftGrams = grams(left);
  const rightGrams = grams(right);
  let shared = 0;
  for (const [gram, count] of leftGrams) shared += Math.min(count, rightGrams.get(gram) ?? 0);
  const total = left.length - 1 + right.length - 1;
  return total > 0 ? (2 * shared) / total : 0;
}

function pairScore(base: Clause, revised: Clause) {
  const left = evidenceText(base.text);
  const right = evidenceText(revised.text);
  if (left === right) return 4;
  const score = similarity(left, right);
  if (score >= 0.55) return 1 + score;
  if (score >= 0.32) return 0.2 + score;
  return 0;
}

function alignClauses(base: Clause[], revised: Clause[]): AlignedRow[] {
  const n = base.length;
  const m = revised.length;
  const width = m + 1;
  const scores = new Float64Array((n + 1) * width);
  const moves = new Uint8Array((n + 1) * width);
  const scoreAt = (i: number, j: number) => scores[i * width + j] ?? 0;

  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      let best = scoreAt(i - 1, j);
      let move: Move = 0;
      const skipRevised = scoreAt(i, j - 1);
      if (skipRevised > best + 1e-9) {
        best = skipRevised;
        move = 1;
      }
      const left = base[i - 1];
      const right = revised[j - 1];
      if (left && right) {
        const pair = pairScore(left, right);
        if (pair > 0) {
          const paired = scoreAt(i - 1, j - 1) + pair;
          if (paired > best + 1e-9) {
            best = paired;
            move = 2;
          }
        }
      }
      scores[i * width + j] = best;
      moves[i * width + j] = move;
    }
  }

  const rows: AlignedRow[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const move = moves[i * width + j] ?? 0;
      if (move === 2) {
        const left = base[i - 1];
        const right = revised[j - 1];
        if (!left || !right) throw new Error('无法对照条款。');
        rows.push({ base: left, revised: right });
        i -= 1;
        j -= 1;
        continue;
      }
      if (move === 1) {
        const right = revised[j - 1];
        if (!right) throw new Error('无法对照条款。');
        rows.push({ revised: right });
        j -= 1;
        continue;
      }
      const left = base[i - 1];
      if (!left) throw new Error('无法对照条款。');
      rows.push({ base: left });
      i -= 1;
      continue;
    }
    if (i > 0) {
      const left = base[i - 1];
      if (!left) throw new Error('无法对照条款。');
      rows.push({ base: left });
      i -= 1;
    } else {
      const right = revised[j - 1];
      if (!right) throw new Error('无法对照条款。');
      rows.push({ revised: right });
      j -= 1;
    }
  }
  return rows.reverse();
}

const wordSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null;

function tokensOf(text: string): string[] {
  if (!wordSegmenter) return Array.from(text);
  return Array.from(wordSegmenter.segment(text), (part) => part.segment);
}

function spansFrom(tokens: string[], kinds: SpanKind[]): DiffSpan[] {
  const spans: DiffSpan[] = [];
  tokens.forEach((text, index) => {
    const kind = kinds[index] ?? 'same';
    const last = spans[spans.length - 1];
    if (last && last.kind === kind) last.text += text;
    else spans.push({ kind, text });
  });
  return spans;
}

/**
 * Token-level diff. Both outputs concatenate back to the exact input text, so
 * the UI can render the original wording around highlighted changes.
 */
export function diffTexts(
  baseText: string,
  revisedText: string,
): { base: DiffSpan[]; revised: DiffSpan[] } {
  const baseTokens = tokensOf(baseText);
  const revisedTokens = tokensOf(revisedText);
  const baseKinds: SpanKind[] = baseTokens.map(() => 'removed');
  const revisedKinds: SpanKind[] = revisedTokens.map(() => 'added');

  let prefix = 0;
  while (
    prefix < baseTokens.length &&
    prefix < revisedTokens.length &&
    baseTokens[prefix] === revisedTokens[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < baseTokens.length - prefix &&
    suffix < revisedTokens.length - prefix &&
    baseTokens[baseTokens.length - 1 - suffix] === revisedTokens[revisedTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  for (let index = 0; index < prefix; index += 1) {
    baseKinds[index] = 'same';
    revisedKinds[index] = 'same';
  }
  for (let offset = 0; offset < suffix; offset += 1) {
    baseKinds[baseTokens.length - 1 - offset] = 'same';
    revisedKinds[revisedTokens.length - 1 - offset] = 'same';
  }

  const n = baseTokens.length - prefix - suffix;
  const m = revisedTokens.length - prefix - suffix;
  if (n > 0 && m > 0 && n * m <= PAIR_LIMIT) {
    const width = m + 1;
    const grid = new Int32Array((n + 1) * width);
    const cell = (row: number, column: number) => grid[row * width + column] ?? 0;
    for (let row = 1; row <= n; row += 1) {
      for (let column = 1; column <= m; column += 1) {
        const left = baseTokens[prefix + row - 1] ?? '';
        const right = revisedTokens[prefix + column - 1] ?? '';
        grid[row * width + column] =
          left === right
            ? cell(row - 1, column - 1) + 1
            : Math.max(cell(row - 1, column), cell(row, column - 1));
      }
    }
    let row = n;
    let column = m;
    while (row > 0 && column > 0) {
      const left = baseTokens[prefix + row - 1] ?? '';
      const right = revisedTokens[prefix + column - 1] ?? '';
      if (left === right) {
        baseKinds[prefix + row - 1] = 'same';
        revisedKinds[prefix + column - 1] = 'same';
        row -= 1;
        column -= 1;
      } else if (cell(row - 1, column) >= cell(row, column - 1)) {
        row -= 1;
      } else {
        column -= 1;
      }
    }
  }

  return {
    base: spansFrom(baseTokens, baseKinds),
    revised: spansFrom(revisedTokens, revisedKinds),
  };
}

function toFinding(row: AlignedRow): Finding {
  const { base, revised } = row;
  if (base && revised) {
    if (evidenceText(base.text) === evidenceText(revised.text)) {
      return {
        key: `b${base.index}:r${revised.index}`,
        kind: 'same',
        base,
        revised,
        baseSpans: [{ kind: 'same', text: base.text }],
        revisedSpans: [{ kind: 'same', text: revised.text }],
      };
    }
    const diff = diffTexts(base.text, revised.text);
    return {
      key: `b${base.index}:r${revised.index}`,
      kind: 'changed',
      base,
      revised,
      baseSpans: diff.base,
      revisedSpans: diff.revised,
    };
  }
  if (base) {
    return {
      key: `b${base.index}:r-`,
      kind: 'removed',
      base,
      baseSpans: [{ kind: 'removed', text: base.text }],
      revisedSpans: [],
    };
  }
  if (!revised) throw new Error('无法生成差异条款。');
  return {
    key: `b-:r${revised.index}`,
    kind: 'added',
    revised,
    baseSpans: [],
    revisedSpans: [{ kind: 'added', text: revised.text }],
  };
}

export function compareVersions(baseBody: string, revisedBody: string): Comparison {
  const base = segmentClauses(baseBody);
  const revised = segmentClauses(revisedBody);
  if (!baseBody.trim() || !revisedBody.trim()) {
    return { base, revised, findings: [], error: null };
  }
  if (base.length > MAX_CLAUSES || revised.length > MAX_CLAUSES) {
    return {
      base,
      revised,
      findings: [],
      error: `每个版本最多对照 ${MAX_CLAUSES} 个条款。请先合并或拆分文本后再试。`,
    };
  }
  const findings = alignClauses(base, revised).map(toFinding);
  return { base, revised, findings, error: null };
}

export function lineRange(clause: Clause) {
  return clause.startLine === clause.endLine
    ? String(clause.startLine)
    : `${clause.startLine}–${clause.endLine}`;
}

export function findingTitle(finding: Finding) {
  if (finding.base && finding.revised) {
    return finding.base.label === finding.revised.label
      ? finding.base.label
      : `原版${finding.base.label} / 修订版${finding.revised.label}`;
  }
  if (finding.base) return finding.base.label;
  if (finding.revised) return finding.revised.label;
  return '未命名条款';
}

export function findingPosition(finding: Finding) {
  const parts: string[] = [];
  if (finding.base) parts.push(`原版第 ${lineRange(finding.base)} 行`);
  if (finding.revised) parts.push(`修订版第 ${lineRange(finding.revised)} 行`);
  return parts.join('，');
}

function quoteLines(text: string) {
  return text.split(/\r\n|\r|\n/).map((line) => `> ${line}`.trimEnd());
}

function termsOf(spans: DiffSpan[], kind: 'removed' | 'added') {
  return [
    ...new Set(
      spans
        .filter((span) => span.kind === kind)
        .map((span) => span.text.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    ),
  ]
    .slice(0, 12)
    .map((term) => truncated(term, 80));
}

export function reviewChecklist(review: ContractReview, findings: Finding[]): string {
  const entries = new Map<string, ReviewEntry>();
  for (const entry of review.entries) entries.set(entry.key, entry);
  const diffs = findings.filter((finding) => finding.kind !== 'same');
  const counts: Record<ReviewStatus, number> = { open: 0, confirmed: 0, skipped: 0 };
  for (const finding of diffs) {
    counts[entries.get(finding.key)?.status ?? 'open'] += 1;
  }

  const lines = [
    '# 合同审阅清单',
    '',
    `- 原版：${review.base.title || '未命名原版'}`,
    `- 修订版：${review.revised.title || '未命名修订版'}`,
    `- 差异条款：${diffs.length} 处`,
    `- 处理进度：待复核 ${counts.open} 处；已确认 ${counts.confirmed} 处；暂不处理 ${counts.skipped} 处`,
    '',
    '> 本清单只记录文本对照和审阅人填写的信息，不判断条款的合法性、合规性或有效性，也不构成法律意见。',
    '',
  ];

  if (!diffs.length) {
    lines.push('两个版本没有文字差异。', '');
    return lines.join('\n');
  }

  diffs.forEach((finding, index) => {
    const entry = entries.get(finding.key) ?? openEntry(finding.key);
    const action = entry.action.trim().replace(/\s+/g, ' ');
    lines.push(`## ${index + 1}. ${kindLabels[finding.kind]} · ${findingTitle(finding)}`, '');
    lines.push(
      `- [${entry.status === 'confirmed' ? 'x' : ' '}] 人工核对：${statusLabels[entry.status]}；风险：${riskLabels[entry.risk]}`,
    );
    lines.push(`- 处理状态：${statusLabels[entry.status]}`);
    lines.push(`- 风险等级（审阅人标注）：${riskLabels[entry.risk]}`);
    lines.push(`- 处理动作 / 复审意见：${action || '未填写'}`);
    if (finding.base) {
      lines.push(`- 原版条款：${finding.base.label}（原文第 ${lineRange(finding.base)} 行）`);
    } else {
      lines.push('- 原版条款：无对应条款');
    }
    if (finding.revised) {
      lines.push(
        `- 修订版条款：${finding.revised.label}（原文第 ${lineRange(finding.revised)} 行）`,
      );
    } else {
      lines.push('- 修订版条款：无对应条款');
    }
    lines.push('');
    lines.push('原版原文：');
    lines.push(...quoteLines(finding.base?.text ?? '（修订版新增，原版无对应条款）'), '');
    lines.push('修订版原文：');
    lines.push(...quoteLines(finding.revised?.text ?? '（原版条款已删除，修订版无对应条款）'), '');
    if (finding.kind === 'changed') {
      const removed = termsOf(finding.baseSpans, 'removed');
      const added = termsOf(finding.revisedSpans, 'added');
      if (removed.length) lines.push(`- 原版中删除或调整的文字：${removed.join('、')}`, '');
      if (added.length) lines.push(`- 修订版中新增或调整的文字：${added.join('、')}`, '');
    }
  });

  lines.push('---', '', '由法务与合同审阅助手在本地生成。');
  return lines.join('\n');
}

export function checklistFileName(review: ContractReview) {
  const title = (review.base.title || review.revised.title || '合同')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return `合同审阅清单-${title || '合同'}.md`;
}

export function sampleDraft(): ReviewDraft {
  return {
    base: {
      title: '示例 · 服务合同（原版）',
      body: [
        '第一条 服务范围',
        '乙方为甲方提供园区网络维护，服务时间为工作日 9:00 至 18:00。',
        '',
        '第二条 付款方式',
        '合同签订后 10 个工作日内，甲方向乙方支付合同总额的 30%；验收后支付剩余 70%。',
        '',
        '第三条 保密',
        '双方对履行合同过程中知悉的商业秘密承担保密义务，保密期限为合同终止后一年。',
        '',
        '第四条 违约责任',
        '任何一方迟延履行的，每迟延一日按合同总额的 0.5% 支付违约金。',
        '',
        '第五条 合同解除',
        '甲方可提前 30 日书面通知乙方解除合同，并按已完成服务结算费用。',
        '',
        '第六条 争议解决',
        '双方发生争议的，应提交北京仲裁委员会仲裁。',
      ].join('\n'),
    },
    revised: {
      title: '示例 · 服务合同（修订版）',
      body: [
        '第一条 服务范围',
        '乙方为甲方提供园区网络维护，服务时间为工作日 8:00 至 20:00，并在节假日提供电话支持。',
        '',
        '第二条 付款方式',
        '合同签订后 10 个工作日内，甲方向乙方支付合同总额的 50%；验收后支付剩余 50%。',
        '',
        '第三条 保密',
        '双方对履行合同过程中知悉的商业秘密承担保密义务，保密期限为合同终止后三年。',
        '',
        '第四条 违约责任',
        '任何一方迟延履行的，每迟延一日按合同总额的 1% 支付违约金。',
        '',
        '第五条 争议解决',
        '双方发生争议的，应提交上海仲裁委员会仲裁。',
        '',
        '第六条 数据保护',
        '乙方应按照甲方要求处理服务过程中接触的个人信息，并在合同终止后删除相关数据。',
      ].join('\n'),
    },
    entries: {},
  };
}
