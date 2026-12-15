import { expect, it } from 'vitest';
import { askKnowledge } from './knowledge';

const reception = {
  id: 'visitors',
  title: '园区通行办法',
  body: [
    '园区分区管理',
    '规定：访客通行证｜提前一天由接待人提交。',
    '适用：访客通行证｜工作日到访，且有接待员工。',
    '咨询：访客通行证｜园区前台 8012。',
    '适用：施工出入证｜仅施工团队。',
  ].join('\n'),
};

it('returns only sourced rules and their own conditions and contact', () => {
  const answer = askKnowledge([reception], '访客通行证怎么办理？');
  expect(answer.status).toBe('answered');
  expect(answer.evidence).toMatchObject([
    { anchor: 'visitors:2', text: '规定：访客通行证｜提前一天由接待人提交。' },
    { anchor: 'visitors:3', text: '适用：访客通行证｜工作日到访，且有接待员工。' },
    { anchor: 'visitors:4', text: '咨询：访客通行证｜园区前台 8012。' },
  ]);
});

it('exposes different rules together and abstains when source material is removed or irrelevant', () => {
  const revised = {
    id: 'updated',
    title: '通行新通知',
    body: '规定：访客通行证｜仅接受当天申请。',
  };
  const conflict = askKnowledge([reception, revised], '访客通行证');
  expect(conflict.status).toBe('review');
  expect(conflict.evidence.map(({ anchor }) => anchor)).toContain('updated:1');
  expect(askKnowledge([reception], '生育津贴有多少？').status).toBe('unanswered');
  expect(askKnowledge([], '访客通行证怎么办理？')).toEqual({ status: 'unanswered', evidence: [] });
});

it('retrieves ordinary policy text from a distinctive single term without guessing for generic queries', () => {
  const plain = {
    id: 'expenses',
    title: '出差财务须知',
    body: '差旅报销须先开具发票，再填报申请。\n工资于每月十日发放。',
  };
  expect(askKnowledge([plain], '报销怎么走？')).toMatchObject({
    status: 'answered',
    evidence: [{ anchor: 'expenses:1', text: '差旅报销须先开具发票，再填报申请。' }],
  });
  expect(askKnowledge([plain], '流程怎么走？').status).toBe('unanswered');
  expect(askKnowledge([plain], '新员工如何入职？').evidence).toEqual([]);
});

it('keeps a different labelled topic from being cited as context for an adjacent plain rule', () => {
  const mixed = {
    id: 'entry',
    title: '通行须知',
    body: [
      '访客通行证凭身份证办理。',
      '适用：访客车辆｜只允许临时来访车辆。',
      '咨询：南门门岗。',
    ].join('\n'),
  };
  expect(askKnowledge([mixed], '访客通行证').evidence.map(({ anchor }) => anchor)).toEqual([
    'entry:1',
  ]);
  expect(
    askKnowledge(
      [{ ...mixed, body: '访客通行证凭身份证办理。\n咨询：前台窗口。' }],
      '访客通行证',
    ).evidence.map(({ anchor }) => anchor),
  ).toEqual(['entry:1', 'entry:2']);
});
