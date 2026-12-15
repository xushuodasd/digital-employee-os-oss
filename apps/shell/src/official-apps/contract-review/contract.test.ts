import { describe, expect, it } from 'vitest';
import {
  checklistFileName,
  compareVersions,
  decodeContract,
  draftFromReview,
  reviewChecklist,
  reviewFromDraft,
  sampleDraft,
  segmentClauses,
} from './contract';

describe('合同条款对照', () => {
  it('按条款编号分段，并对齐新增、删除和修改的条款', () => {
    const draft = sampleDraft();
    const { base, revised, findings } = compareVersions(draft.base.body, draft.revised.body);

    expect(base.map((clause) => clause.label)).toEqual([
      '第一条 服务范围',
      '第二条 付款方式',
      '第三条 保密',
      '第四条 违约责任',
      '第五条 合同解除',
      '第六条 争议解决',
    ]);
    expect(revised).toHaveLength(6);
    expect(base[0]?.startLine).toBe(1);
    expect(base[0]?.endLine).toBe(2);

    expect(findings.filter((finding) => finding.kind === 'changed')).toHaveLength(5);
    const removed = findings.find((finding) => finding.kind === 'removed');
    expect(removed?.base?.text).toContain('合同解除');
    expect(removed?.revised).toBeUndefined();
    const added = findings.find((finding) => finding.kind === 'added');
    expect(added?.revised?.text).toContain('数据保护');
    expect(added?.base).toBeUndefined();

    const arbitration = findings.find(
      (finding) => finding.kind === 'changed' && finding.revised?.label.includes('争议解决'),
    );
    expect(arbitration?.base?.label).toContain('第六条');
    expect(arbitration?.revised?.label).toContain('第五条');
  });

  it('标出删除与新增的词，并保持两侧原文逐字可还原', () => {
    const { findings } = compareVersions(
      '第一条 付款\n由甲方向乙方支付首期款项。',
      '第一条 付款\n由甲方向乙方支付尾期款项。',
    );
    const finding = findings[0];
    expect(finding?.kind).toBe('changed');
    if (!finding?.base || !finding.revised) throw new Error('缺少对照条款');

    expect(finding.baseSpans.map((span) => span.text).join('')).toBe(finding.base.text);
    expect(finding.revisedSpans.map((span) => span.text).join('')).toBe(finding.revised.text);
    expect(
      finding.baseSpans.some((span) => span.kind === 'removed' && span.text.includes('首')),
    ).toBe(true);
    expect(
      finding.revisedSpans.some((span) => span.kind === 'added' && span.text.includes('尾')),
    ).toBe(true);
  });

  it('没有标题时按空行段落或单行分段', () => {
    expect(segmentClauses('甲方：某公司\n乙方：某服务商').map((clause) => clause.label)).toEqual([
      '第 1 段',
      '第 2 段',
    ]);
    expect(segmentClauses('第一段内容。\n\n第二段内容。').map((clause) => clause.text)).toEqual([
      '第一段内容。',
      '第二段内容。',
    ]);
  });

  it('持久化载荷可往返解码，并拒绝不支持的版本与字段', () => {
    const draft = sampleDraft();
    const comparison = compareVersions(draft.base.body, draft.revised.body);
    const saved = reviewFromDraft(
      {
        ...draft,
        entries: {
          'b1:r1': {
            key: 'b1:r1',
            risk: 'high',
            status: 'confirmed',
            action: ' 核对付款节点 ',
          },
        },
      },
      comparison.findings,
    );

    expect(saved.entries).toEqual([
      { key: 'b1:r1', risk: 'high', status: 'confirmed', action: '核对付款节点' },
    ]);
    expect(decodeContract({ ...saved } as Record<string, unknown>)).toEqual(saved);
    expect(draftFromReview(saved).entries['b1:r1']?.action).toBe('核对付款节点');
    expect(() => decodeContract({ ...saved, version: 2 } as Record<string, unknown>)).toThrow();
    expect(() =>
      decodeContract({
        ...saved,
        entries: [{ key: 'bogus', risk: 'low', status: 'open', action: '' }],
      } as Record<string, unknown>),
    ).toThrow();
    expect(() =>
      decodeContract({ ...saved, base: { title: '超'.repeat(81), body: '' } } as Record<
        string,
        unknown
      >),
    ).toThrow();
  });

  it('导出带条款位置、原文和人工状态的审阅清单', () => {
    const draft = sampleDraft();
    const comparison = compareVersions(draft.base.body, draft.revised.body);
    const review = reviewFromDraft(
      {
        ...draft,
        entries: {
          'b1:r1': {
            key: 'b1:r1',
            risk: 'medium',
            status: 'confirmed',
            action: '确认付款比例',
          },
        },
      },
      comparison.findings,
    );

    const checklist = reviewChecklist(review, comparison.findings);
    expect(checklist).toContain('# 合同审阅清单');
    expect(checklist).toContain('## 2. 文字调整 · 第二条 付款方式');
    expect(checklist).toContain('- [x] 人工核对：已确认；风险：中');
    expect(checklist).toContain('- 处理状态：已确认');
    expect(checklist).toContain('- 风险等级（审阅人标注）：中');
    expect(checklist).toContain('- 处理动作 / 复审意见：确认付款比例');
    expect(checklist).toContain('- 原版条款：第二条 付款方式（原文第');
    expect(checklist).toContain('> 合同签订后 10 个工作日内');
    expect(checklist).toContain('（修订版新增，原版无对应条款）');
    expect(checklist).toContain('不构成法律意见');
    expect(checklistFileName(review)).toBe('合同审阅清单-示例 · 服务合同（原版）.md');
  });
});
