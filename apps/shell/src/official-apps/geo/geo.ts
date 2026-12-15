import {
  bounded,
  evidenceText,
  record,
  sourceLines,
  type EvidenceLine,
} from '../text-evidence/source';

export const maxSources = 8;
export const maxQuestions = 24;
export const maxActions = 30;
export const maxSourceTitle = 80;
export const maxSourceUrl = 300;
export const maxSourceBody = 4000;
export const maxQuestionLength = 160;
export const maxKeywords = 100;
export const maxActionLength = 160;
export const maxNote = 200;
export const maxFindings = 100;

export type GeoSourceKind = 'material' | 'page';

export type GeoSource = {
  id: string;
  kind: GeoSourceKind;
  title: string;
  url: string;
  body: string;
};

export type GeoQuestion = {
  id: string;
  text: string;
  keywords: string;
};

export type GeoAction = {
  id: string;
  text: string;
  done: boolean;
};

export type FindingStatus = 'open' | 'resolved' | 'ignored';

export type FindingRecord = {
  status: FindingStatus;
  note: string;
};

export type GeoAudit = {
  version: 1;
  sources: GeoSource[];
  questions: GeoQuestion[];
  actions: GeoAction[];
  findings: Record<string, FindingRecord>;
};

export type QuestionStatus = 'supported' | 'ambiguous' | 'missing';

export type GeoCitation = {
  anchor: string;
  sourceId: string;
  sourceTitle: string;
  line: number;
  text: string;
};

export type GeoClaimReading = GeoCitation & {
  topic: string;
  value: string;
};

export type GeoClaimConflict = {
  key: string;
  topic: string;
  values: string[];
  readings: GeoClaimReading[];
};

export type GeoQuestionAudit = {
  key: string;
  questionId: string;
  text: string;
  status: QuestionStatus;
  reason: string;
  citations: GeoCitation[];
  conflicts: GeoClaimConflict[];
};

export type GeoAnalysis = {
  questions: GeoQuestionAudit[];
  conflicts: GeoClaimConflict[];
  counts: {
    supported: number;
    ambiguous: number;
    missing: number;
  };
};

export type GeoReviewItem = {
  key: string;
  kind: 'question' | 'claim';
  title: string;
  summary: string;
  refs: GeoCitation[];
  status: FindingStatus;
  note: string;
  suggestedAction: string;
};

export const statusLabels: Record<QuestionStatus, string> = {
  supported: '有据可引',
  ambiguous: '表述含糊',
  missing: '缺少答案',
};

export const findingStatusLabels: Record<FindingStatus, string> = {
  open: '待复核',
  resolved: '已处理',
  ignored: '忽略',
};

export const kindLabels: Record<GeoSourceKind, string> = {
  material: '产品材料',
  page: '页面原文',
};

const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const pageUrlPattern = /^(?:https?:\/\/[^\s]+|\/[^\s]*)$/;
const findingStatuses = new Set<FindingStatus>(['open', 'resolved', 'ignored']);

export function emptyAudit(): GeoAudit {
  return { version: 1, sources: [], questions: [], actions: [], findings: {} };
}

export function createSampleAudit(): GeoAudit {
  return {
    version: 1,
    sources: [
      {
        id: 'sample-brief',
        kind: 'material',
        title: '产品资料 · 星图 CRM',
        url: '',
        body: [
          '产品定位：星图 CRM｜面向 20-200 人的销售与客户成功团队，统一客户档案、跟进记录和续约提醒。',
          '集成能力：星图 CRM｜提供开放 API 与 Webhook，可与现有 CRM 双向同步客户和商机；标准连接器覆盖飞书、企业微信和钉钉。',
          '数据导出：星图 CRM｜管理员可按客户、商机和跟进记录导出 CSV，导出记录保留 180 天。',
          '部署周期：星图 CRM｜标准 SaaS 开通为 5 个工作日。',
          '价格：标准版每年 999 元，包含 10 个账号。',
          '服务支持：星图 CRM｜工作日 9:00-18:00 提供在线支持，响应时间不超过 2 小时。',
        ].join('\n'),
      },
      {
        id: 'sample-faq',
        kind: 'page',
        title: '官网 · 常见问题',
        url: 'https://example.com/faq',
        body: [
          '星图 CRM 适合哪些团队？面向 20-200 人的销售与客户成功团队，统一客户档案和续约提醒。',
          '可以导出数据吗？管理员可以导出 CSV，导出记录保留 90 天。',
          '部署需要多久？标准 SaaS 开通通常需要 10 个工作日，复杂集成另计。',
          '价格怎么计算？标准版每年 1200 元，包含 10 个账号。',
          '是否支持私有化部署？私有化部署需要单独评估，请联系销售。',
        ].join('\n'),
      },
      {
        id: 'sample-security',
        kind: 'page',
        title: '官网 · 安全与合规',
        url: 'https://example.com/security',
        body: '安全与合规：星图 CRM｜通过 ISO 27001 认证，数据存储在境内可用区。',
      },
    ],
    questions: [
      { id: 'sample-q-integration', text: '与现有 CRM 如何集成？', keywords: '集成, CRM' },
      { id: 'sample-q-export', text: '数据可以导出吗？', keywords: '导出, 记录' },
      { id: 'sample-q-deploy', text: '部署需要多长时间？', keywords: '部署, 工作日' },
      { id: 'sample-q-private', text: '是否支持私有化部署？', keywords: '私有化, 部署' },
      { id: 'sample-q-quarterly', text: '能否按季度付费？', keywords: '季度, 付费' },
      { id: 'sample-q-security', text: '有哪些安全认证？', keywords: '安全, 认证' },
    ],
    actions: [],
    findings: {},
  };
}

function isPageUrl(value: string) {
  return value === '' || pageUrlPattern.test(value);
}

function isGeoSource(value: unknown): value is GeoSource {
  if (!record(value)) return false;
  const { id, kind, title, url, body } = value;
  return (
    typeof id === 'string' &&
    idPattern.test(id) &&
    (kind === 'material' || kind === 'page') &&
    bounded(title, maxSourceTitle) &&
    Boolean(title.trim()) &&
    bounded(url, maxSourceUrl) &&
    (kind !== 'page' || isPageUrl(url)) &&
    bounded(body, maxSourceBody) &&
    Boolean(body.trim())
  );
}

function isGeoQuestion(value: unknown): value is GeoQuestion {
  if (!record(value)) return false;
  const { id, text, keywords } = value;
  return (
    typeof id === 'string' &&
    idPattern.test(id) &&
    bounded(text, maxQuestionLength) &&
    Boolean(text.trim()) &&
    bounded(keywords, maxKeywords)
  );
}

function isGeoAction(value: unknown): value is GeoAction {
  if (!record(value)) return false;
  const { id, text, done } = value;
  return (
    typeof id === 'string' &&
    idPattern.test(id) &&
    bounded(text, maxActionLength) &&
    Boolean(text.trim()) &&
    typeof done === 'boolean'
  );
}

function isFindingRecord(value: unknown): value is FindingRecord {
  if (!record(value)) return false;
  const { status, note } = value;
  return (
    typeof status === 'string' &&
    findingStatuses.has(status as FindingStatus) &&
    bounded(note, maxNote)
  );
}

function validFindings(value: unknown): value is Record<string, FindingRecord> {
  if (!record(value) || Object.keys(value).length > maxFindings) return false;
  return Object.entries(value).every(
    ([key, item]) =>
      key.length > 0 && key.length <= 90 && key.trim() === key && isFindingRecord(item),
  );
}

function uniqueIds(values: Array<{ id: string }>) {
  return new Set(values.map(({ id }) => id)).size === values.length;
}

export function decodeGeo(data: Record<string, unknown>): GeoAudit {
  if (!Object.keys(data).length) return emptyAudit();
  const { version, sources, questions, actions, findings } = data;
  if (
    version !== 1 ||
    !Array.isArray(sources) ||
    sources.length > maxSources ||
    !sources.every(isGeoSource) ||
    !uniqueIds(sources) ||
    !Array.isArray(questions) ||
    questions.length > maxQuestions ||
    !questions.every(isGeoQuestion) ||
    !uniqueIds(questions) ||
    !Array.isArray(actions) ||
    actions.length > maxActions ||
    !actions.every(isGeoAction) ||
    !uniqueIds(actions)
  ) {
    throw new Error('无法读取此版本的 GEO 审计，请重新加载。');
  }
  if (!validFindings(findings)) {
    throw new Error('无法读取此版本的 GEO 审计，请重新加载。');
  }
  return {
    version: 1,
    sources: sources.map(({ id, kind, title, url, body }) => ({ id, kind, title, url, body })),
    questions: questions.map(({ id, text, keywords }) => ({ id, text, keywords })),
    actions: actions.map(({ id, text, done }) => ({ id, text, done })),
    findings: Object.fromEntries(
      Object.entries(findings).map(([key, item]) => [
        key,
        { status: item.status, note: item.note },
      ]),
    ),
  };
}

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const questionNoise = new Set([
  '如何',
  '怎么',
  '怎样',
  '什么',
  '哪些',
  '哪个',
  '哪里',
  '是否',
  '可以',
  '能否',
  '需要',
  '多少',
  '多久',
  '多长',
  '请问',
  '你们',
  '我们',
  '这个',
  '那个',
  '产品',
  '相关',
  '具体',
  '目前',
  '现在',
  '时候',
  '情况',
  '介绍',
  '一下',
  '支持',
  '以及',
  '还是',
  '或者',
  '并且',
  '因为',
  '所以',
]);

const hedge =
  /可能|大概|暂定|待定|视情况|以实际为准|预计|或将|尚未|不确定|酌情|单独评估|另计|另行|请联系/;

function questionTerms(text: string): string[] {
  return [
    ...new Set(
      Array.from(segmenter.segment(text))
        .filter(({ isWordLike }) => isWordLike)
        .map(({ segment }) => evidenceText(segment))
        .filter((term) => term.length >= 2 && !questionNoise.has(term)),
    ),
  ];
}

export function parseKeywords(input: string): string[] {
  return [
    ...new Set(
      input
        .split(/[,，、;；\n]+/)
        .map((term) => evidenceText(term))
        .filter((term) => term.length >= 2),
    ),
  ].slice(0, 8);
}

type GeoLine = {
  source: GeoSource;
  line: EvidenceLine;
  normalized: string;
};

function toCitation(line: GeoLine): GeoCitation {
  return {
    anchor: line.line.anchor,
    sourceId: line.source.id,
    sourceTitle: line.source.title,
    line: line.line.line,
    text: line.line.text,
  };
}

const claimUnit =
  '个工作日|工作日|个月|万元|小时|分钟|公里|千米|GB|TB|年|月|天|元|次|%|％|人|台|件|周';
// Capture the quantity together with the spacing used in the source so the report can
// quote the original evidence text; comparisons still use a normalized key.
const claimPattern = new RegExp(
  `([\\p{Script=Han}A-Za-z][\\p{Script=Han}A-Za-z ]{1,24}?)` +
    '(?:为|是|约|可达|最多|最少|最高|最低|不超过|不少于|长达|仅需|只需|需要|售价|定价|价格|收费|一般|通常|大约)?' +
    `\\s*(\\d+(?:\\.\\d+)?\\s*(?:${claimUnit}))`,
  'giu',
);
const claimFiller =
  /(?:为|是|约|可达|最多|最少|最高|最低|不超过|不少于|长达|仅需|只需|需要|售价|定价|价格|收费|一般|通常|大约|每年|每月|保留)$/;
const clauseBreak = /[，。；;！？!?、|｜]/;

function stableHash(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function claimTopic(raw: string) {
  let topic = raw.replace(/\s+/g, ' ').trim();
  for (let index = 0; index < 6 && claimFiller.test(topic); index += 1) {
    topic = topic.replace(claimFiller, '').trim();
  }
  return topic;
}

const claimReadingsLimit = 8;
const claimConflictLimit = 20;

function findClaimConflicts(lines: GeoLine[]): GeoClaimConflict[] {
  const groups = new Map<
    string,
    { topic: string; values: Map<string, string>; readings: GeoClaimReading[] }
  >();

  for (const line of lines) {
    for (const clause of line.line.text.split(clauseBreak)) {
      const text = clause.trim();
      if (!text) continue;
      for (const match of text.matchAll(claimPattern)) {
        const topic = claimTopic(match[1] ?? '');
        const value = (match[2] ?? '').trim();
        const topicKey = evidenceText(topic);
        if (topicKey.length < 2 || !value) continue;
        const valueKey = evidenceText(value);
        if (!valueKey) continue;
        const group: {
          topic: string;
          values: Map<string, string>;
          readings: GeoClaimReading[];
        } = groups.get(topicKey) ?? {
          topic,
          values: new Map<string, string>(),
          readings: [],
        };
        // Keep the first display spelling for each normalized value so that
        // spacing or punctuation differences do not count as separate claims.
        if (!group.values.has(valueKey)) group.values.set(valueKey, value);
        if (
          group.readings.length < claimReadingsLimit &&
          !group.readings.some(
            (item) => item.anchor === line.line.anchor && evidenceText(item.value) === valueKey,
          )
        ) {
          group.readings.push({ ...toCitation(line), topic, value });
        }
        groups.set(topicKey, group);
      }
    }
  }

  return [...groups.entries()]
    .filter(([, group]) => group.values.size > 1)
    .map(([topicKey, group]) => ({
      key: `claim:${topicKey.slice(0, 40)}:${stableHash(topicKey)}`,
      topic: group.topic,
      values: [...group.values.values()],
      readings: group.readings,
    }))
    .sort((left, right) => right.readings.length - left.readings.length)
    .slice(0, claimConflictLimit);
}

function auditQuestion(
  question: GeoQuestion,
  lines: GeoLine[],
  conflicts: GeoClaimConflict[],
): GeoQuestionAudit {
  const key = `question:${question.id}`;
  const terms = [
    ...new Set([...questionTerms(question.text), ...parseKeywords(question.keywords)]),
  ];
  if (!terms.length) {
    return {
      key,
      questionId: question.id,
      text: question.text,
      status: 'ambiguous',
      reason: '问题中没有可用于匹配的具体名词或关键词。',
      citations: [],
      conflicts: [],
    };
  }

  const normalizedQuestion = evidenceText(question.text);
  const scored = lines.flatMap((line) => {
    const hits = terms.filter((term) => line.normalized.includes(term));
    if (!hits.length) return [];
    const phraseBonus =
      normalizedQuestion.length >= 4 && line.normalized.includes(normalizedQuestion) ? 3 : 0;
    return [{ line, hits: hits.length, score: hits.length * 2 + phraseBonus }];
  });
  const strongThreshold = Math.min(2, terms.length);
  const strong = scored.filter(({ hits }) => hits >= strongThreshold);
  const pool = strong.length ? strong : scored;
  if (!pool.length) {
    return {
      key,
      questionId: question.id,
      text: question.text,
      status: 'missing',
      reason: '材料中没有覆盖这个问题的原文。',
      citations: [],
      conflicts: [],
    };
  }

  const highest = Math.max(...pool.map(({ score }) => score));
  const citations = pool
    .filter(({ score }) => score === highest)
    .slice(0, 4)
    .map(({ line }) => toCitation(line));
  const related = conflicts.filter((conflict) =>
    conflict.readings.some((reading) =>
      citations.some((citation) => citation.anchor === reading.anchor),
    ),
  );

  if (!strong.length) {
    return {
      key,
      questionId: question.id,
      text: question.text,
      status: 'ambiguous',
      reason: '只找到零散匹配，未形成可直接引用的答案。',
      citations,
      conflicts: related,
    };
  }

  if (citations.some((citation) => hedge.test(citation.text))) {
    return {
      key,
      questionId: question.id,
      text: question.text,
      status: 'ambiguous',
      reason: '找到相关表述，但原文包含条件性或待定措辞，不能作为确定答案。',
      citations,
      conflicts: related,
    };
  }

  return {
    key,
    questionId: question.id,
    text: question.text,
    status: 'supported',
    reason: '材料中有可直接引用的表述。',
    citations,
    conflicts: related,
  };
}

export function analyzeAudit(audit: GeoAudit): GeoAnalysis {
  const lines: GeoLine[] = audit.sources.flatMap((source) =>
    sourceLines(source).map((line) => ({
      source,
      line,
      normalized: evidenceText(line.text),
    })),
  );
  const conflicts = findClaimConflicts(lines);
  const questions = audit.questions.map((question) => auditQuestion(question, lines, conflicts));
  return {
    questions,
    conflicts,
    counts: {
      supported: questions.filter(({ status }) => status === 'supported').length,
      ambiguous: questions.filter(({ status }) => status === 'ambiguous').length,
      missing: questions.filter(({ status }) => status === 'missing').length,
    },
  };
}

function recordFor(audit: GeoAudit, key: string): FindingRecord {
  return audit.findings[key] ?? { status: 'open', note: '' };
}

export function reviewItems(audit: GeoAudit, analysis = analyzeAudit(audit)): GeoReviewItem[] {
  const items: GeoReviewItem[] = [];

  for (const question of analysis.questions) {
    const stored = audit.findings[question.key];
    if (question.status === 'supported' && !stored) continue;
    const current = recordFor(audit, question.key);
    items.push({
      key: question.key,
      kind: 'question',
      title: question.text,
      summary: question.reason,
      refs: question.citations,
      status: current.status,
      note: current.note,
      suggestedAction:
        question.status === 'missing'
          ? `补充「${question.text}」的可引用答案，并标注来源。`
          : `明确「${question.text}」的确定说法，删除条件性或待定措辞。`,
    });
  }

  for (const conflict of analysis.conflicts) {
    const current = recordFor(audit, conflict.key);
    items.push({
      key: conflict.key,
      kind: 'claim',
      title: `口径不一致：${conflict.topic}`,
      summary: `原文出现 ${conflict.values.length} 种数字口径，请人工核对。`,
      refs: conflict.readings.map((reading) => ({
        anchor: reading.anchor,
        sourceId: reading.sourceId,
        sourceTitle: reading.sourceTitle,
        line: reading.line,
        text: reading.text,
      })),
      status: current.status,
      note: current.note,
      suggestedAction: `核对并统一「${conflict.topic}」的口径（${conflict.values.join(' / ')}）。`,
    });
  }

  const rank = (status: FindingStatus) => (status === 'open' ? 0 : status === 'resolved' ? 1 : 2);
  return items.sort((left, right) => {
    const byStatus = rank(left.status) - rank(right.status);
    if (byStatus) return byStatus;
    if (left.kind === right.kind) return 0;
    return left.kind === 'question' ? -1 : 1;
  });
}

export function canonicalizeAudit(draft: GeoAudit): GeoAudit {
  const sources = draft.sources.map((source) => ({
    ...source,
    title: source.title.trim(),
    url: source.kind === 'page' ? source.url.trim() : '',
  }));
  const questions = draft.questions.map((question) => ({
    ...question,
    text: question.text.trim(),
    keywords: question.keywords.trim(),
  }));
  const actions = draft.actions.map((action) => ({ ...action, text: action.text.trim() }));
  const base: GeoAudit = {
    version: 1,
    sources,
    questions,
    actions,
    findings: {},
  };
  const analysis = analyzeAudit(base);
  const statusByKey = new Map<string, QuestionStatus>(
    analysis.questions.map((item) => [item.key, item.status] as const),
  );
  const allowed = new Set<string>([
    ...statusByKey.keys(),
    ...analysis.conflicts.map(({ key }) => key),
  ]);
  const findings: Record<string, FindingRecord> = {};
  for (const [key, item] of Object.entries(draft.findings)) {
    if (!allowed.has(key)) continue;
    const note = item.note.trim();
    // Supported questions only appear in the review queue when explicitly flagged,
    // so their record is kept even while it still has the default open state.
    if (statusByKey.get(key) === 'supported' || item.status !== 'open' || note) {
      findings[key] = { status: item.status, note };
    }
  }
  return { version: 1, sources, questions, actions, findings };
}

export function reviewAudit(draft: GeoAudit): {
  audit: GeoAudit;
  errors: string[];
  valid: boolean;
} {
  const audit = canonicalizeAudit(draft);
  const errors: string[] = [];
  if (audit.sources.length > maxSources) errors.push(`来源材料最多 ${maxSources} 份。`);
  if (audit.questions.length > maxQuestions) errors.push(`问题最多 ${maxQuestions} 个。`);
  if (audit.actions.length > maxActions) errors.push(`行动项最多 ${maxActions} 项。`);
  if (audit.sources.some(({ title }) => !title)) errors.push('材料标题不能为空。');
  if (audit.sources.some(({ body }) => !body.trim())) errors.push('材料正文不能为空。');
  if (audit.sources.some(({ title }) => title.length > maxSourceTitle)) {
    errors.push(`材料标题最多 ${maxSourceTitle} 字。`);
  }
  if (audit.sources.some(({ body }) => body.length > maxSourceBody)) {
    errors.push(`材料正文最多 ${maxSourceBody} 字。`);
  }
  if (audit.sources.some(({ url }) => url.length > maxSourceUrl)) {
    errors.push(`页面地址最多 ${maxSourceUrl} 字。`);
  }
  if (
    audit.sources.some(
      ({ kind, url }) => kind === 'page' && url !== '' && !pageUrlPattern.test(url),
    )
  ) {
    errors.push('页面地址需以 http(s):// 或 / 开头，也可以留空。');
  }
  if (audit.questions.some(({ text }) => !text)) errors.push('问题内容不能为空。');
  if (audit.questions.some(({ text }) => text.length > maxQuestionLength)) {
    errors.push(`问题最多 ${maxQuestionLength} 字。`);
  }
  if (audit.questions.some(({ keywords }) => keywords.length > maxKeywords)) {
    errors.push(`关键词最多 ${maxKeywords} 字。`);
  }
  if (audit.actions.some(({ text }) => !text)) errors.push('行动项内容不能为空。');
  if (audit.actions.some(({ text }) => text.length > maxActionLength)) {
    errors.push(`行动项最多 ${maxActionLength} 字。`);
  }
  if (errors.length) return { audit, errors: [...new Set(errors)], valid: false };

  try {
    // Validate the complete payload with the same decoder used when it is read back.
    const decoded = decodeGeo(audit as unknown as Record<string, unknown>);
    return { audit: decoded, errors: [], valid: true };
  } catch (error) {
    return {
      audit,
      errors: [error instanceof Error ? error.message : '审计数据格式有误，请检查后重试。'],
      valid: false,
    };
  }
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`,
      );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function sourceLineCount(source: GeoSource) {
  return sourceLines(source).length;
}
