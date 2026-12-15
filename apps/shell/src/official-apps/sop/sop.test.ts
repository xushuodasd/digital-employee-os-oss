import { expect, it } from 'vitest';
import { compareSop, correctionList, type Sop } from './sop';

const rule = { id: 'retain', title: '档案保管', required: '保存三年' };
const drafts = [
  { id: 'old', title: '一版规范', body: '# 档案保管\n纸质文件和电子记录保存两年。' },
  {
    id: 'new',
    title: '二版规范',
    body: '档案保管：纸质文件保存三年。\n档案保管：电子记录保存两年。',
  },
  { id: 'different', title: '另一份规范', body: '送审前由编写人校对。' },
];

it('distinguishes wording drift, contradictory excerpts and missing clauses using the same rule', () => {
  const comparison = compareSop(drafts, [rule]);
  expect(comparison).toMatchObject([
    { sourceId: 'old', status: 'different', evidence: [{ anchor: 'old:2' }] },
    { sourceId: 'new', status: 'review', evidence: [{ anchor: 'new:1' }, { anchor: 'new:2' }] },
    { sourceId: 'different', status: 'missing', evidence: [] },
  ]);
});

it('recomputes after changing the requirement and emits corrections with original lines and notes', () => {
  const state: Sop = {
    version: 1,
    rules: [{ ...rule, required: '保存两年' }],
    sources: drafts,
    notes: { 'new:retain': '需统一纸质文件与电子记录的保管期限。' },
  };
  expect(compareSop(state.sources, state.rules)[0]?.status).toBe('matched');
  const report = correctionList(state);
  expect(report).toContain('二版规范 · 档案保管 · 人工复核');
  expect(report).toContain('第 1 行：档案保管：纸质文件保存三年。');
  expect(report).toContain('需统一纸质文件与电子记录的保管期限。');
  expect(report).toContain('另一份规范 · 档案保管 · 缺失');
  expect(report).not.toContain('一版规范 · 档案保管');
});

it('requires human review when the expected wording is explicitly negated', () => {
  const negated = { id: 'draft', title: '测试版', body: '档案保管：电子记录无需保存三年。' };
  expect(compareSop([negated], [rule])[0]?.status).toBe('review');
});

it.each(['不需保存三年', '无须一律保存三年'])(
  'keeps a negated requirement in its correction evidence (%s)',
  (clause) => {
    const source = { id: 'draft', title: '评审稿', body: `档案保管：${clause}。` };
    expect(compareSop([source], [rule])[0]).toMatchObject({
      status: 'review',
      evidence: [{ anchor: 'draft:1', text: source.body }],
    });
    expect(correctionList({ version: 1, rules: [rule], sources: [source], notes: {} })).toContain(
      source.body,
    );
  },
);
