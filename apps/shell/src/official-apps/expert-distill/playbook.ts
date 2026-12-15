import { newId } from '../../shell/id';
import { bounded, isoDate, record, sourceLines } from '../text-evidence/source';

export const subjectLimit = 8;
export const recordLimit = 8;
export const recordBodyLimit = 1500;
export const evidenceLimit = 24;
export const answerLimit = 600;
export const stepLimit = 18;
export const stepEvidenceLimit = 6;
export const titleLimit = 100;
export const subjectNameLimit = 60;
export const subjectRoleLimit = 80;
export const recordTitleLimit = 80;
export const stepTitleLimit = 80;
export const stepActionLimit = 400;
export const stepNoteLimit = 240;

export type FollowUpKind = 'reasoning' | 'exception' | 'boundary';

export const followUpKinds = [
  { id: 'reasoning', label: '判断依据' },
  { id: 'exception', label: '例外情形' },
  { id: 'boundary', label: '边界条件' },
] as const satisfies ReadonlyArray<{ id: FollowUpKind; label: string }>;

export type InterviewSubject = { id: string; name: string; role: string };

export type InterviewRecord = {
  id: string;
  subjectId: string;
  title: string;
  date: string;
  body: string;
};

export type CapturedEvidence = {
  id: string;
  recordId: string;
  line: number;
  followUp: FollowUpKind;
  answer: string;
};

export type DecisionStep = {
  id: string;
  title: string;
  action: string;
  prerequisites: string;
  exceptions: string;
  counterexample: string;
  evidenceIds: string[];
  reviewed: boolean;
};

export type Playbook = {
  version: 1;
  title: string;
  subjects: InterviewSubject[];
  records: InterviewRecord[];
  evidence: CapturedEvidence[];
  steps: DecisionStep[];
};

export type PlaybookIssue = { stepId: string | null; message: string };

const identifier = /^[A-Za-z0-9_-]{1,64}$/;
const lineCeiling = 2000;

export function emptyPlaybook(): Playbook {
  return { version: 1, title: '', subjects: [], records: [], evidence: [], steps: [] };
}

export function followUpLabel(kind: FollowUpKind) {
  return followUpKinds.find((item) => item.id === kind)?.label ?? '追问';
}

export function snippet(value: string, max = 30) {
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

export function followUpPrompt(quote: string, kind: FollowUpKind): string {
  const topic = snippet(quote, 26);
  switch (kind) {
    case 'reasoning':
      return `围绕「${topic}」，您当时依据哪些线索、数据或经验作出判断？`;
    case 'exception':
      return `在什么情况下，「${topic}」不再适用？请说出一个具体情形。`;
    case 'boundary':
      return `「${topic}」在时间、数量或角色上有什么边界？越过边界会怎样？`;
  }
}

function isFollowUpKind(value: unknown): value is FollowUpKind {
  return value === 'reasoning' || value === 'exception' || value === 'boundary';
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}

function isSubject(value: unknown): value is InterviewSubject {
  return (
    record(value) &&
    validId(value.id) &&
    bounded(value.name, subjectNameLimit) &&
    Boolean(value.name.trim()) &&
    bounded(value.role, subjectRoleLimit)
  );
}

function isRecord(value: unknown): value is InterviewRecord {
  return (
    record(value) &&
    validId(value.id) &&
    validId(value.subjectId) &&
    bounded(value.title, recordTitleLimit) &&
    Boolean(value.title.trim()) &&
    isoDate(value.date) &&
    bounded(value.body, recordBodyLimit) &&
    Boolean(value.body.trim())
  );
}

function isEvidence(value: unknown): value is CapturedEvidence {
  return (
    record(value) &&
    validId(value.id) &&
    validId(value.recordId) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line >= 1 &&
    value.line <= lineCeiling &&
    isFollowUpKind(value.followUp) &&
    bounded(value.answer, answerLimit) &&
    Boolean(value.answer.trim())
  );
}

function isStep(value: unknown): value is DecisionStep {
  return (
    record(value) &&
    validId(value.id) &&
    bounded(value.title, stepTitleLimit) &&
    bounded(value.action, stepActionLimit) &&
    bounded(value.prerequisites, stepNoteLimit) &&
    bounded(value.exceptions, stepNoteLimit) &&
    bounded(value.counterexample, stepNoteLimit) &&
    Array.isArray(value.evidenceIds) &&
    value.evidenceIds.length <= stepEvidenceLimit &&
    value.evidenceIds.every(validId) &&
    new Set(value.evidenceIds).size === value.evidenceIds.length &&
    typeof value.reviewed === 'boolean'
  );
}

export function decodePlaybook(data: Record<string, unknown>): Playbook {
  if (!Object.keys(data).length) return emptyPlaybook();
  const { version, title, subjects, records, evidence, steps } = data;
  if (
    version !== 1 ||
    !bounded(title, titleLimit) ||
    !Array.isArray(subjects) ||
    subjects.length > subjectLimit ||
    !subjects.every(isSubject) ||
    !Array.isArray(records) ||
    records.length > recordLimit ||
    !records.every(isRecord) ||
    !Array.isArray(evidence) ||
    evidence.length > evidenceLimit ||
    !evidence.every(isEvidence) ||
    !Array.isArray(steps) ||
    steps.length > stepLimit ||
    !steps.every(isStep)
  ) {
    throw new Error('无法读取已保存的经验手册，请重新加载。');
  }

  const subjectList = subjects as InterviewSubject[];
  const recordList = records as InterviewRecord[];
  const evidenceList = evidence as CapturedEvidence[];
  const stepList = steps as DecisionStep[];

  const subjectIds = new Set(subjectList.map((item) => item.id));
  const recordIds = new Set(recordList.map((item) => item.id));
  const evidenceIds = new Set(evidenceList.map((item) => item.id));
  const stepIds = new Set(stepList.map((item) => item.id));
  if (subjectIds.size !== subjectList.length || recordIds.size !== recordList.length) {
    throw new Error('经验手册中存在重复的对象或记录，请重新加载。');
  }
  if (evidenceIds.size !== evidenceList.length || stepIds.size !== stepList.length) {
    throw new Error('经验手册中存在重复的摘录或步骤，请重新加载。');
  }
  if (recordList.some((item) => !subjectIds.has(item.subjectId))) {
    throw new Error('经验手册中的访谈对象引用有误，请重新加载。');
  }

  const linesByRecord = new Map<string, Set<number>>(
    recordList.map((item) => [item.id, new Set(sourceLines(item).map((line) => line.line))]),
  );
  const combinations = new Set<string>();
  for (const item of evidenceList) {
    if (!linesByRecord.get(item.recordId)?.has(item.line)) {
      throw new Error('经验手册中的原文行引用有误，请重新加载。');
    }
    const key = `${item.recordId}:${item.line}:${item.followUp}`;
    if (combinations.has(key)) {
      throw new Error('经验手册中存在重复的追问摘录，请重新加载。');
    }
    combinations.add(key);
  }
  if (stepList.some((item) => item.evidenceIds.some((id) => !evidenceIds.has(id)))) {
    throw new Error('经验手册中的证据引用有误，请重新加载。');
  }

  return {
    version: 1,
    title,
    subjects: subjectList.map(({ id, name, role }) => ({ id, name, role })),
    records: recordList.map(({ id, subjectId, title: recordTitle, date, body }) => ({
      id,
      subjectId,
      title: recordTitle,
      date,
      body,
    })),
    evidence: evidenceList.map(({ id, recordId, line, followUp, answer }) => ({
      id,
      recordId,
      line,
      followUp,
      answer,
    })),
    steps: stepList.map(
      ({
        id,
        title: stepTitle,
        action,
        prerequisites,
        exceptions,
        counterexample,
        evidenceIds: links,
        reviewed,
      }) => ({
        id,
        title: stepTitle,
        action,
        prerequisites,
        exceptions,
        counterexample,
        evidenceIds: [...links],
        reviewed,
      }),
    ),
  };
}

export function citationOf(playbook: Playbook, evidence: CapturedEvidence) {
  const source = playbook.records.find((item) => item.id === evidence.recordId);
  if (!source) return `第 ${evidence.line} 行`;
  const subject = playbook.subjects.find((item) => item.id === source.subjectId);
  return `［${subject?.name ?? '未署名'} · ${source.title} · 第 ${evidence.line} 行］`;
}

export function quoteOf(playbook: Playbook, evidence: CapturedEvidence) {
  const source = playbook.records.find((item) => item.id === evidence.recordId);
  if (!source) return '';
  return sourceLines(source).find((line) => line.line === evidence.line)?.text ?? '';
}

export function reviewPlaybook(playbook: Playbook): {
  issues: PlaybookIssue[];
  exportable: boolean;
} {
  const issues: PlaybookIssue[] = [];
  if (!playbook.records.length) {
    issues.push({ stepId: null, message: '请先添加至少一份访谈记录。' });
  }
  if (!playbook.steps.length) {
    issues.push({ stepId: null, message: '请至少整理一条经验步骤。' });
  }

  const evidenceById = new Map<string, CapturedEvidence>(
    playbook.evidence.map((item) => [item.id, item]),
  );
  for (const [index, step] of playbook.steps.entries()) {
    const number = index + 1;
    if (!step.title.trim()) {
      issues.push({ stepId: step.id, message: `经验步骤 ${number} 缺少判断事项。` });
    }
    if (!step.action.trim()) {
      issues.push({ stepId: step.id, message: `经验步骤 ${number} 缺少做法。` });
    }
    if (!step.reviewed) {
      issues.push({ stepId: step.id, message: `经验步骤 ${number} 尚未复核。` });
    }
    if (!step.evidenceIds.length) {
      issues.push({ stepId: step.id, message: `经验步骤 ${number} 缺少访谈证据。` });
    }
    for (const id of step.evidenceIds) {
      const evidence = evidenceById.get(id);
      if (!evidence || !quoteOf(playbook, evidence)) {
        issues.push({ stepId: step.id, message: `经验步骤 ${number} 引用的原文摘录已不存在。` });
      }
    }
  }
  return { issues, exportable: issues.length === 0 };
}

export function playbookDocument(playbook: Playbook): string | null {
  if (!reviewPlaybook(playbook).exportable) return null;
  const title = playbook.title.trim() || '专家经验手册';
  const subjects = playbook.subjects
    .map((item) => `${item.name}${item.role ? `（${item.role}）` : ''}`)
    .join('、');
  const lines = [
    `# ${title}`,
    '',
    `访谈对象：${subjects}`,
    `访谈记录：${playbook.records.length} 份｜追问摘录：${playbook.evidence.length} 条｜经验步骤：${playbook.steps.length} 条`,
    '',
    '## 经验步骤',
    '',
  ];

  for (const [index, step] of playbook.steps.entries()) {
    lines.push(`### ${index + 1}. ${step.title.trim()}`);
    lines.push(`- 做法：${step.action.trim()}`);
    lines.push(`- 前提：${step.prerequisites.trim() || '未填写'}`);
    lines.push(`- 例外：${step.exceptions.trim() || '未填写'}`);
    lines.push(`- 反例：${step.counterexample.trim() || '未填写'}`);
    lines.push('', '证据：');
    for (const id of step.evidenceIds) {
      const evidence = playbook.evidence.find((item) => item.id === id);
      if (!evidence) continue;
      const quote = quoteOf(playbook, evidence);
      lines.push(`- ${citationOf(playbook, evidence)}`);
      lines.push(`  - 原文：「${quote}」`);
      lines.push(
        `  - 追问（${followUpLabel(evidence.followUp)}）：${followUpPrompt(quote, evidence.followUp)}`,
      );
      lines.push(`  - 专家原话：${evidence.answer.trim()}`);
    }
    lines.push('');
  }

  lines.push('## 访谈记录', '');
  for (const item of playbook.records) {
    const subject = playbook.subjects.find((entry) => entry.id === item.subjectId);
    lines.push(
      `- ${item.date}｜${subject?.name ?? '未署名'}${subject?.role ? `（${subject.role}）` : ''}｜${item.title}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export function playbookFileName(title: string) {
  const base = (title.trim() || '专家经验')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || '专家经验'}-经验手册.md`;
}

export function sampleArchive(): {
  subjects: InterviewSubject[];
  records: InterviewRecord[];
} {
  return {
    subjects: [
      { id: 'sample-wangmin', name: '王敏', role: '华南区售后主管' },
      { id: 'sample-zhouqing', name: '周青', role: '区域技术工程师' },
    ],
    records: [
      {
        id: 'sample-visit',
        subjectId: 'sample-wangmin',
        title: '上门判断与雨季排查',
        date: '2026-11-18',
        body: [
          '客户报修后，我先问设备运行了多久，再看故障是否在现场就能复现。',
          '如果同一故障七天内第二次报修，我会直接安排上门，不再让客户自行重启。',
          '现场复现不了但客户能提供视频的，按可复现处理，先寄配件并约访。',
          '雨季的南方客户，主板受潮的概率高，排查顺序要从电源板开始。',
          '连续三个客户报同一型号的异响，我会停下来查批次，而不是逐单维修。',
        ].join('\n'),
      },
      {
        id: 'sample-escalation',
        subjectId: 'sample-zhouqing',
        title: '备件与升级边界',
        date: '2026-11-25',
        body: [
          '单次上门如果超过两小时还没找到原因，我会升级给区域技术组。',
          '客户自己的电工已改动线路的，我们先出书面风险说明，再决定是否上门。',
          '保修期外的旧机型，配件等待超过五天的，改走以换代修。',
          '涉及安全开关失效的，不论保修状态，当天必须到场。',
        ].join('\n'),
      },
    ],
  };
}

export function nextStep(evidence: CapturedEvidence, quote: string): DecisionStep {
  return {
    id: newId(),
    title: snippet(quote, 30),
    action: evidence.answer.trim(),
    prerequisites: '',
    exceptions: '',
    counterexample: '',
    evidenceIds: [evidence.id],
    reviewed: false,
  };
}
