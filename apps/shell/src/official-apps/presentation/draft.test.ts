import { describe, expect, it } from 'vitest';
import { generateDraft } from './draft';

describe('generateDraft', () => {
  it('识别未注明分类的进展、数字来源和下一步', () => {
    const draft = generateDraft(
      '  北区交付复盘  ',
      '北区试点按期上线。验收 24 项全部通过。周五将完成南区培训。',
    );
    expect(draft.title).toBe('北区交付复盘');
    expect(draft.slides.map(({ title, bullets }) => [title, bullets])).toEqual([
      ['北区交付复盘', []],
      ['主要论点', ['北区试点按期上线。']],
      ['证据', ['验收 24 项全部通过。']],
      ['行动项', ['周五将完成南区培训。']],
    ]);
  });

  it('保留多行同一章节并允许补充无材料来源的内容', () => {
    const draft = generateDraft('客户复盘', '证据：\n- 邮件收到客户确认\n- 纪要记录测试通过');
    expect(draft.slides[1]?.bullets).toEqual([]);
    expect(draft.slides[2]?.bullets).toEqual(['邮件收到客户确认', '纪要记录测试通过']);
    expect(draft.slides[3]?.bullets).toEqual([]);
  });

  it('将超出单页容量的材料分配到后续页而不遗漏内容', () => {
    const materials = Array.from({ length: 15 }, (_, index) => `结论条目 ${index + 1}`);
    const draft = generateDraft('客户复盘', `主要论点：\n${materials.join('\n')}`);
    expect(
      draft.slides
        .filter((slide) => slide.title.startsWith('主要论点'))
        .flatMap((slide) => slide.bullets),
    ).toEqual(materials);
    expect(draft.slides.every((slide) => slide.bullets.length <= 12)).toBe(true);
  });
});
