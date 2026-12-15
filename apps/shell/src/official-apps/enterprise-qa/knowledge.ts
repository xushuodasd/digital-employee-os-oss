import { bounded, evidenceText, isSource, sourceLimit, sourceLines } from '../text-evidence/source';
import type { EvidenceLine, TextSource } from '../text-evidence/source';

type EvidenceKind = 'rule' | 'condition' | 'contact';
type Clause = EvidenceLine & { topic: string; value: string; kind: EvidenceKind };
type KnowledgeAnswer = { status: 'answered' | 'review' | 'unanswered'; evidence: Clause[] };
export type Knowledge = { version: 1; question: string; sources: TextSource[] };

const categories: Record<string, EvidenceKind> = {
  规定: 'rule',
  条款: 'rule',
  流程: 'rule',
  办法: 'rule',
  适用: 'condition',
  条件: 'condition',
  例外: 'condition',
  咨询: 'contact',
  联系人: 'contact',
  联系: 'contact',
};
const tag = /^(?:[-*]\s*)?(规定|条款|流程|办法|适用|条件|例外|咨询|联系人|联系)\s*[:：]\s*(.+)$/;
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const queryNoise = new Set([
  '办理',
  '怎么',
  '如何',
  '政策',
  '制度',
  '可以',
  '申请',
  '公司',
  '员工',
  '规定',
  '多少',
  '是否',
  '咨询',
  '流程',
  '说明',
  '资料',
  '要求',
  '什么',
  '需要',
  '能否',
]);

export function decodeKnowledge(data: Record<string, unknown>): Knowledge {
  if (!Object.keys(data).length) return { version: 1, question: '', sources: [] };
  const { question, sources } = data;
  if (
    data.version !== 1 ||
    !bounded(question, 280) ||
    !Array.isArray(sources) ||
    sources.length > sourceLimit ||
    !sources.every(isSource) ||
    new Set(sources.map(({ id }) => id)).size !== sources.length
  ) {
    throw new Error('无法读取已保存的知识库。');
  }
  return { version: 1, question, sources };
}

function clausesOf(source: TextSource): Clause[] {
  return sourceLines(source).map((line) => {
    const marker = tag.exec(line.text);
    const kind = categories[marker?.[1] ?? ''] ?? 'rule';
    const body = marker?.[2] ?? line.text;
    const pair = marker && /^([^|｜]+)[|｜](.+)$/.exec(body);
    return { ...line, topic: pair?.[1]?.trim() ?? '', kind, value: pair?.[2]?.trim() ?? body };
  });
}

function materialTerms(question: string) {
  return new Set(
    Array.from(segmenter.segment(question))
      .filter(({ isWordLike }) => isWordLike)
      .map(({ segment }) => evidenceText(segment))
      .filter((term) => term.length > 1 && !queryNoise.has(term)),
  );
}

function scoreClause(clause: Clause, question: string, terms: Set<string>) {
  const topic = evidenceText(clause.topic);
  if (topic.length > 1 && question.includes(topic)) return 100 + topic.length;
  const evidence = evidenceText(clause.topic + ' ' + clause.value);
  const repeated = [...terms].filter((term) => evidence.includes(term)).length;
  if (repeated >= 2) return repeated;
  if (terms.size === 1 && repeated === 1) return 1;
  return question.length >= 4 && evidence.includes(question) ? 5 : 0;
}

function contextFor(rule: Clause, clauses: Clause[]) {
  const topic = evidenceText(rule.topic);
  const relatedTopic = (other: Clause) => Boolean(topic && evidenceText(other.topic) === topic);
  const between = clauses.find(
    (other) => other.sourceId === rule.sourceId && other.line === rule.line + 1,
  );
  return clauses.filter((item) => {
    if (item.kind === 'rule' || item.sourceId !== rule.sourceId) return false;
    if (item.topic) return relatedTopic(item);
    const distance = item.line - rule.line;
    return (
      distance === 1 ||
      (distance === 2 &&
        between &&
        between.kind !== 'rule' &&
        (!between.topic || relatedTopic(between)))
    );
  });
}

export function askKnowledge(sources: TextSource[], questionText: string): KnowledgeAnswer {
  const question = evidenceText(questionText);
  if (question.length < 2) return { status: 'unanswered', evidence: [] };
  const terms = materialTerms(questionText);
  const clauses = sources.flatMap(clausesOf);
  const ranks = clauses
    .filter((clause) => clause.kind === 'rule')
    .map((clause) => ({ clause, score: scoreClause(clause, question, terms) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score);
  const best = ranks[0];
  if (best) {
    const group = evidenceText(best.clause.topic);
    const sameTopic = group
      ? ranks.filter(({ clause }) => evidenceText(clause.topic) === group)
      : [];
    const multipleVersions =
      new Set(sameTopic.map(({ clause }) => evidenceText(clause.value))).size > 1;
    const ambiguity = ranks.some(
      ({ clause, score }) =>
        score === best.score &&
        (group
          ? evidenceText(clause.topic) !== group
          : evidenceText(clause.value) !== evidenceText(best.clause.value)),
    );
    const selected =
      sameTopic.length && !ambiguity
        ? sameTopic
        : ranks.filter(({ score }) => score === best.score);
    const evidence = new Map<string, Clause>();
    for (const { clause } of selected.slice(0, 8)) {
      for (const item of [clause, ...contextFor(clause, clauses).slice(0, 6)]) {
        evidence.set(item.anchor, item);
      }
    }
    return {
      status: multipleVersions || ambiguity ? 'review' : 'answered',
      evidence: [...evidence.values()],
    };
  }
  return { status: 'unanswered', evidence: [] };
}
