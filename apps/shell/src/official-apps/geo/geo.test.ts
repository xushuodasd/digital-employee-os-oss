import { describe, expect, it } from 'vitest';
import { sourceLines } from '../text-evidence/source';
import {
  analyzeAudit,
  createSampleAudit,
  decodeGeo,
  emptyAudit,
  reviewAudit,
  reviewItems,
  type GeoAudit,
} from './geo';
import { geoFileName, geoReportDocument } from './geoDocument';

function asPayload(audit: GeoAudit) {
  return audit as unknown as Record<string, unknown>;
}

describe('GEO 审计分析', () => {
  it('maps buyer questions to source citations and separates gaps, hedges and claim conflicts', () => {
    const audit = createSampleAudit();
    const analysis = analyzeAudit(audit);
    const statuses = Object.fromEntries(
      analysis.questions.map(({ questionId, status }) => [questionId, status]),
    );

    expect(statuses).toEqual({
      'sample-q-integration': 'supported',
      'sample-q-export': 'supported',
      'sample-q-deploy': 'ambiguous',
      'sample-q-private': 'ambiguous',
      'sample-q-quarterly': 'missing',
      'sample-q-security': 'supported',
    });
    expect(analysis.counts).toEqual({ supported: 3, ambiguous: 2, missing: 1 });
    expect(analysis.conflicts).toHaveLength(3);

    const conflicts = new Map<string, string[]>(
      analysis.conflicts.map(({ topic, values }) => [topic.replace(/\s+/g, ''), values] as const),
    );
    expect(conflicts.get('导出记录')).toEqual(expect.arrayContaining(['180 天', '90 天']));
    expect(conflicts.get('标准SaaS开通')).toEqual(
      expect.arrayContaining(['5 个工作日', '10 个工作日']),
    );
    expect(conflicts.get('标准版')).toEqual(expect.arrayContaining(['999 元', '1200 元']));
  });

  it('quotes the source spelling while comparing only genuinely different quantities', () => {
    const audit = emptyAudit();
    audit.sources = [
      { id: 'brief-a', kind: 'material', title: '资料 A', url: '', body: '导出记录保留 180天。' },
      { id: 'brief-b', kind: 'material', title: '资料 B', url: '', body: '导出记录保留 180 天。' },
    ];
    expect(analyzeAudit(audit).conflicts).toHaveLength(0);

    audit.sources[1] = {
      id: 'brief-b',
      kind: 'material',
      title: '资料 B',
      url: '',
      body: '导出记录保留 90 天。',
    };
    expect(analyzeAudit(audit).conflicts[0]?.values).toEqual(['180天', '90 天']);
  });

  it('cites only real source lines and abstains when the material has no answer', () => {
    const audit = createSampleAudit();
    const analysis = analyzeAudit(audit);

    const exportQuestion = analysis.questions.find(
      ({ questionId }) => questionId === 'sample-q-export',
    );
    expect(exportQuestion?.citations.map(({ anchor }) => anchor)).toEqual([
      'sample-brief:3',
      'sample-faq:2',
    ]);
    expect(exportQuestion?.conflicts).toHaveLength(1);

    const quarterly = analysis.questions.find(
      ({ questionId }) => questionId === 'sample-q-quarterly',
    );
    expect(quarterly?.status).toBe('missing');
    expect(quarterly?.citations).toEqual([]);

    for (const question of analysis.questions) {
      for (const citation of question.citations) {
        const source = audit.sources.find(({ id }) => id === citation.sourceId);
        expect(source).toBeDefined();
        const line = sourceLines(source!).find(({ anchor }) => anchor === citation.anchor);
        expect(line?.text).toBe(citation.text);
      }
    }
  });

  it('builds a review queue for gaps and conflicts without inventing extra findings', () => {
    const audit = createSampleAudit();
    const queue = reviewItems(audit);
    expect(queue.filter(({ status }) => status === 'open')).toHaveLength(6);
    expect(queue.some(({ kind, title }) => kind === 'claim' && title.includes('导出记录'))).toBe(
      true,
    );
    expect(queue.some(({ title }) => title === '与现有 CRM 如何集成？')).toBe(false);
  });
});

describe('GEO 持久化契约', () => {
  it('decodes an empty document and rejects malformed or duplicated payloads', () => {
    expect(decodeGeo({})).toEqual(emptyAudit());
    expect(() => decodeGeo({ version: 2 })).toThrow('无法读取此版本');

    const audit = createSampleAudit();
    const duplicateSources = {
      ...audit,
      sources: [audit.sources[0]!, audit.sources[0]!],
    } as GeoAudit;
    expect(() => decodeGeo(asPayload(duplicateSources))).toThrow();

    const badFindings = {
      ...audit,
      findings: { 'question:sample-q-export': { status: 'unknown', note: '' } },
    } as unknown as GeoAudit;
    expect(() => decodeGeo(asPayload(badFindings))).toThrow();
  });

  it('validates and normalizes the full payload with the same decoder before save', () => {
    const audit = createSampleAudit();
    audit.actions = [{ id: 'action-1', text: '  统一导出记录口径  ', done: false }];

    const reviewed = reviewAudit(audit);
    expect(reviewed.valid).toBe(true);
    expect(reviewed.audit.actions[0]?.text).toBe('统一导出记录口径');
    expect(() => decodeGeo(asPayload(reviewed.audit))).not.toThrow();

    const blank = createSampleAudit();
    blank.actions = [{ id: 'action-1', text: '   ', done: false }];
    const failed = reviewAudit(blank);
    expect(failed.valid).toBe(false);
    expect(failed.errors).toContain('行动项内容不能为空。');
  });
});

describe('GEO 审核报告导出', () => {
  it('exports the citation map, conflicts, checklist and escaped source appendix', () => {
    const audit = createSampleAudit();
    audit.actions = [{ id: 'action-1', text: '统一导出记录口径', done: true }];
    const html = geoReportDocument(audit);
    const document = new DOMParser().parseFromString(html, 'text/html');
    const text = document.body.textContent ?? '';

    expect(document.querySelector('script')).toBeNull();
    expect(text).toContain('问题引用地图与优化清单');
    expect(text).toContain('本报告只依据用户粘贴的 3 份材料');
    expect(text).toContain('导出记录');
    expect(text).toContain('180 天');
    expect(text).toContain('90 天');
    expect(text).toContain('ISO 27001');
    expect(text).toContain('统一导出记录口径');
    expect(html).toContain("default-src 'none'");
    expect(geoFileName(audit)).toBe('GEO审核-产品资料 · 星图 CRM.html');
  });

  it('escapes user source text instead of rendering pasted markup', () => {
    const audit = createSampleAudit();
    const first = audit.sources[0]!;
    audit.sources = [
      {
        ...first,
        title: '<script>alert(1)</script>',
        body: '导出记录保留 180 天 <script>alert(1)</script>',
      },
    ];

    const document = new DOMParser().parseFromString(geoReportDocument(audit), 'text/html');
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('<script>alert(1)</script>');
  });
});
