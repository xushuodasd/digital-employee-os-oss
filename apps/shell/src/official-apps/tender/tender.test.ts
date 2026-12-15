import { describe, expect, it } from 'vitest';
import { checklistCsv, checklistFileName } from './checklistDocument';
import {
  MAX_SOURCE_CHARS,
  classifyTenderClause,
  decodeTender,
  readTenderMaterial,
  reviewTender,
  type Tender,
} from './tender';

const base: Tender = {
  version: 1,
  title: '园区运维响应清单',
  sources: [
    {
      id: 'source-1',
      title: '招标文件',
      body: '投标人须提供营业执照副本。\n技术方案评分：满分 40 分。',
    },
  ],
  items: [
    {
      id: 'item-1',
      category: 'qualification',
      criterion: '提供营业执照副本',
      citation: {
        sourceId: 'source-1',
        line: 1,
        text: '投标人须提供营业执照副本。',
      },
      evidenceStatus: 'missing',
      response: '',
      owner: '',
      dueDate: '',
      note: '',
    },
  ],
};

describe('招标材料导入', () => {
  it('classifies explicit clauses and preserves the exact source line', () => {
    const text = [
      '第一章 投标人资格要求',
      '  投标人须提供营业执照副本。  ',
      '技术方案评分：满分 40 分。',
      '投标文件应密封送达。',
    ].join('\n');
    const imported = readTenderMaterial({ text, title: '', remainingItems: 10 });

    expect(imported.source.title).toBe('第一章 投标人资格要求');
    expect(
      imported.items.map(({ category, citation }) => [category, citation.line, citation.text]),
    ).toEqual([
      ['qualification', 2, '  投标人须提供营业执照副本。  '],
      ['scoring', 3, '技术方案评分：满分 40 分。'],
    ]);
    expect(classifyTenderClause('第一章 投标人资格要求')).toBeNull();
    expect(classifyTenderClause('投标文件应密封送达。')).toBeNull();
  });

  it('rejects empty or oversized material and reports lines and items it skipped', () => {
    expect(() => readTenderMaterial({ text: '  ', title: '', remainingItems: 1 })).toThrow(
      '请粘贴',
    );
    expect(() =>
      readTenderMaterial({
        text: '资'.repeat(MAX_SOURCE_CHARS + 1),
        title: '',
        remainingItems: 1,
      }),
    ).toThrow('不能超过');

    const long = readTenderMaterial({
      text: `资格${'料'.repeat(1_000)}`,
      title: '',
      remainingItems: 1,
    });
    expect(long.items).toEqual([]);
    expect(long.skippedLongLines).toBe(1);

    const limited = readTenderMaterial({
      text: '投标人须提供营业执照。\n技术方案评分：满分 40 分。',
      title: '',
      remainingItems: 1,
    });
    expect(limited.items.map((item) => item.category)).toEqual(['qualification']);
    expect(limited.skippedItemLimit).toBe(1);
  });
});

describe('响应清单持久化与导出', () => {
  it('accepts a valid payload and rejects evidence that no longer matches the exact source', () => {
    expect(decodeTender(base)).toEqual(base);

    const item = base.items[0]!;
    const tampered: Tender = {
      ...base,
      items: [
        {
          ...item,
          citation: { ...item.citation, text: '投标人须提供营业执照。' },
        },
      ],
    };
    expect(() => decodeTender(tampered)).toThrow('原文引用');
    expect(() => decodeTender({ ...base, version: 2 })).toThrow('无法读取此版本');
  });

  it('requires evidence for an evidenced requirement and exports exact citations as CSV', () => {
    const item = base.items[0]!;
    const invalid = reviewTender({
      ...base,
      items: [{ ...item, evidenceStatus: 'evidenced' }],
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors['item-1:response']).toContain('请填写证据说明');

    const valid = reviewTender({
      ...base,
      items: [
        {
          ...item,
          evidenceStatus: 'evidenced',
          response: '证书 "A", 编号 9131',
          owner: '王岚',
          dueDate: '2027-01-15',
        },
      ],
    });
    expect(valid.valid).toBe(true);

    const csv = checklistCsv(valid.tender);
    expect(csv.startsWith(String.fromCharCode(0xfeff) + '序号,类别,响应事项')).toBe(true);
    expect(csv).toContain('投标人须提供营业执照副本。');
    expect(csv).toContain('"证书 ""A"", 编号 9131"');
    expect(csv).toContain('王岚');
    expect(checklistFileName('园区/运维')).toBe('招标响应清单-园区_运维.csv');
  });
});
