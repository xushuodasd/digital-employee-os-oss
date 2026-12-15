import { expect, it } from 'vitest';
import {
  decodePlaybook,
  emptyPlaybook,
  followUpLabel,
  followUpPrompt,
  nextStep,
  playbookDocument,
  playbookFileName,
  quoteOf,
  reviewPlaybook,
  snippet,
  type CapturedEvidence,
  type DecisionStep,
  type InterviewRecord,
  type InterviewSubject,
  type Playbook,
} from './playbook';

const subject: InterviewSubject = { id: 's1', name: '王敏', role: '售后主管' };
const record: InterviewRecord = {
  id: 'r1',
  subjectId: 's1',
  title: '上门判断记录',
  date: '2026-11-18',
  body: '同一故障七天内第二次报修，我会直接安排上门。\n雨季先查电源板。',
};
const evidence: CapturedEvidence = {
  id: 'e1',
  recordId: 'r1',
  line: 1,
  followUp: 'reasoning',
  answer: '二次报修说明问题没有彻底解决。',
};
const step: DecisionStep = {
  id: 'p1',
  title: '二次报修先安排上门',
  action: '直接安排上门。',
  prerequisites: '七天内再次报修',
  exceptions: '客户已自行拆机',
  counterexample: '客户误操作重启不算复发',
  evidenceIds: ['e1'],
  reviewed: true,
};
const handbook: Playbook = {
  version: 1,
  title: '售后判断经验',
  subjects: [subject],
  records: [record],
  evidence: [evidence],
  steps: [step],
};

it('reopens a bounded handbook and rejects unsupported versions, duplicate extracts and broken references', () => {
  expect(decodePlaybook({})).toEqual(emptyPlaybook());
  expect(decodePlaybook(handbook)).toEqual(handbook);
  expect(() => decodePlaybook({ ...handbook, version: 2 })).toThrow(/无法读取/);
  expect(() =>
    decodePlaybook({
      ...handbook,
      evidence: [{ ...evidence, recordId: 'missing' }],
    }),
  ).toThrow(/原文行引用有误/);
  expect(() =>
    decodePlaybook({
      ...handbook,
      steps: [{ ...step, evidenceIds: ['missing'] }],
    }),
  ).toThrow(/证据引用有误/);
  expect(() =>
    decodePlaybook({
      ...handbook,
      evidence: [evidence, { ...evidence, id: 'e2' }],
    }),
  ).toThrow(/重复的追问摘录/);
});

it('blocks unreviewed or unsupported conclusions and explains each missing piece', () => {
  const unsupported = reviewPlaybook({
    ...handbook,
    steps: [{ ...step, evidenceIds: [], reviewed: false }],
  });
  expect(unsupported.exportable).toBe(false);
  expect(unsupported.issues.map(({ message }) => message)).toEqual(
    expect.arrayContaining(['经验步骤 1 尚未复核。', '经验步骤 1 缺少访谈证据。']),
  );
  expect(playbookDocument({ ...handbook, steps: [] })).toBeNull();

  const empty = reviewPlaybook(emptyPlaybook());
  expect(empty.issues.map(({ message }) => message)).toEqual(
    expect.arrayContaining(['请先添加至少一份访谈记录。', '请至少整理一条经验步骤。']),
  );
});

it('exports cited quotes, follow-up prompts and answers so every step can be checked', () => {
  const document = playbookDocument(handbook) ?? '';
  expect(document).toContain('# 售后判断经验');
  expect(document).toContain('### 1. 二次报修先安排上门');
  expect(document).toContain('- 做法：直接安排上门。');
  expect(document).toContain('- 前提：七天内再次报修');
  expect(document).toContain('- 例外：客户已自行拆机');
  expect(document).toContain('- 反例：客户误操作重启不算复发');
  expect(document).toContain('［王敏 · 上门判断记录 · 第 1 行］');
  expect(document).toContain('原文：「同一故障七天内第二次报修，我会直接安排上门。」');
  expect(document).toContain(
    '追问（判断依据）：围绕「同一故障七天内第二次报修，我会直接安排上门。」，您当时依据哪些线索、数据或经验作出判断？',
  );
  expect(document).toContain('专家原话：二次报修说明问题没有彻底解决。');
  expect(document).toContain('- 2026-11-18｜王敏（售后主管）｜上门判断记录');
  expect(playbookFileName('售后 / 判断')).toBe('售后-判断-经验手册.md');
  expect(playbookFileName('')).toBe('专家经验-经验手册.md');
});

it('turns an answer into an editable step that still points at the verbatim line', () => {
  const quote = quoteOf(handbook, evidence);
  const created = nextStep(evidence, quote);
  expect(created).toMatchObject({
    title: '同一故障七天内第二次报修，我会直接安排上门。',
    action: '二次报修说明问题没有彻底解决。',
    evidenceIds: ['e1'],
    reviewed: false,
  });
  expect(created.prerequisites).toBe('');
  expect(created.id).not.toBe(evidence.id);
});

it('frames reasoning, exception and boundary prompts around the same captured words', () => {
  const quote = '连续三个客户报同一型号的异响，我会停下来查批次。';
  const prompts = [
    followUpPrompt(quote, 'reasoning'),
    followUpPrompt(quote, 'exception'),
    followUpPrompt(quote, 'boundary'),
  ];
  expect(new Set(prompts).size).toBe(3);
  expect(prompts.every((prompt) => prompt.includes(snippet(quote, 26)))).toBe(true);
  expect(prompts[0]).toContain('线索、数据或经验');
  expect(prompts[1]).toContain('不再适用');
  expect(prompts[2]).toContain('边界');
  expect(followUpLabel('boundary')).toBe('边界条件');
});
