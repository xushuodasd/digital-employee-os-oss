import { describe, expect, it } from 'vitest';
import { decodePaper, reviewPaper } from './paper';

const source = {
  id: 'source-1',
  citeKey: 'zhang2024',
  authors: '张明',
  year: '2024',
  title: '社区参与的城市实践',
  venue: '城市研究',
  url: '',
  note: '访谈材料第 3 节',
};

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    title: '社区参与与更新机制研究',
    author: '林一',
    abstract: '',
    keywords: '',
    sections: [
      {
        id: 'section-1',
        heading: '引言',
        plan: '交代研究问题',
        content: '社区参与是重要机制[@zhang2024]。',
      },
    ],
    sources: [source],
    revisions: [],
    ...overrides,
  };
}

describe('论文数据边界', () => {
  it('round-trips user source data and keeps the export review valid', () => {
    const paper = decodePaper(payload());
    expect(paper.sources[0]).toEqual(source);
    const review = reviewPaper(paper);
    expect(review.canExport).toBe(true);
    expect(review.errors).toEqual([]);
    expect(review.citedKeys).toEqual(['zhang2024']);
  });

  it('rejects an unknown schema version', () => {
    expect(() => decodePaper(payload({ version: 2 }))).toThrow('无法读取此版本的论文数据');
  });

  it('rejects a full payload over the persisted size limit', () => {
    const content = '字'.repeat(2400);
    const sections = Array.from({ length: 12 }, (_, index) => ({
      id: `section-${index}`,
      heading: '章节',
      plan: '',
      content,
    }));
    const revisions = Array.from({ length: 4 }, (_, index) => ({
      id: `revision-${index}`,
      label: '快照',
      savedAt: '2026-12-04T00:00:00.000Z',
      title: '社区参与与更新机制研究',
      author: '林一',
      abstract: '',
      keywords: '',
      sections,
    }));
    const raw = payload({ sections });
    raw.revisions = revisions;
    expect(() => decodePaper(raw)).toThrow('220 KiB');
  });
});
