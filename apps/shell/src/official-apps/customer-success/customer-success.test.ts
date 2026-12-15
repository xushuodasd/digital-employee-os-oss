import { describe, expect, it } from 'vitest';
import {
  advise,
  decodeWorkspace,
  emptyWorkspace,
  recommendationErrors,
  reviewWorkspace,
  sampleWorkspace,
  type CustomerCase,
  type Service,
  type Workspace,
} from './customer-success';
import { recommendationDocument, recommendationFileName } from './recommendation';

function data(workspace: Workspace) {
  return workspace as unknown as Record<string, unknown>;
}

function serviceOf(workspace: Workspace, id: string): Service {
  const found = workspace.services.find((item) => item.id === id);
  if (!found) throw new Error(`missing service ${id}`);
  return found;
}

function caseOf(workspace: Workspace, id: string): CustomerCase {
  const found = workspace.cases.find((item) => item.id === id);
  if (!found) throw new Error(`missing case ${id}`);
  return found;
}

describe('增值服务判断', () => {
  it('keeps the labelled sample valid and round-trips through the decoder', () => {
    const sample = sampleWorkspace();
    const review = reviewWorkspace(sample);

    expect(review.errors).toEqual([]);
    expect(review.valid).toBe(true);
    expect(review.workspace.fixture).toBe('sample');
    expect(decodeWorkspace(data(sample))).toEqual(sample);
    expect(decodeWorkspace({})).toEqual(emptyWorkspace());
  });

  it('marks a case with missing evidence as incomplete and keeps every source and next step', () => {
    const sample = sampleWorkspace();
    const advice = advise(serviceOf(sample, 'svc-migration'), caseOf(sample, 'case-east'));

    expect(advice.verdict).toBe('incomplete');
    expect(advice.headline).toContain('信息还不完整');
    expect(advice.tierStatus).toBe('met');
    expect(advice.unverifiedCount).toBe(1);
    expect(advice.items.map((item) => item.status)).toEqual(['met', 'met', 'unverified']);
    expect(advice.items[0]).toMatchObject({
      label: '合同处于有效期内',
      source: '交付手册 · 3.1',
      evidence: 'CRM 合同 HT-2026-018，有效期至 2027-06-30',
    });
    expect(advice.items[2]).toMatchObject({
      label: '客户侧已指定迁移对接人',
      note: '尚未核实。',
    });
    expect(advice.followUp).toContain('提交迁移评估表');
    expect(advice.source).toBe('交付手册 · 3.5');
  });

  it('reports a tier mismatch and unmet facts as incompatible instead of guessing', () => {
    const sample = sampleWorkspace();
    const advice = advise(serviceOf(sample, 'svc-migration'), caseOf(sample, 'case-northwest'));

    expect(advice.verdict).toBe('incompatible');
    expect(advice.headline).toBe('客户层级不在「数据迁移与初始化」的适用范围内。');
    expect(advice.tierStatus).toBe('unmet');
    expect(advice.tierNote).toContain('基础版');
    expect(advice.items.map((item) => item.status)).toEqual(['met', 'unmet', 'met']);
    expect(advice.items[1]?.evidence).toBe('客户尚未提供字段清单');
  });

  it('allows a fully evidenced, eligible case and treats met-without-evidence as unverified', () => {
    const sample = sampleWorkspace();
    const eligible = advise(serviceOf(sample, 'svc-success'), caseOf(sample, 'case-health'));
    expect(eligible.verdict).toBe('eligible');
    expect(eligible.tierStatus).toBe('met');
    expect(eligible.items.every((item) => item.status === 'met')).toBe(true);

    const target = caseOf(sample, 'case-east');
    const unverified: CustomerCase = {
      ...target,
      tier: '专业版',
      checks: {
        ...target.checks,
        'req-success-contract': { state: 'met', evidence: '合同金额 42 万元' },
        'req-success-review': { state: 'met', evidence: '' },
        'req-success-account': { state: 'met', evidence: '财务确认无逾期' },
      },
    };
    const advice = advise(serviceOf(sample, 'svc-success'), unverified);
    expect(advice.verdict).toBe('incomplete');
    expect(advice.unverifiedCount).toBe(1);
    expect(advice.items[1]).toMatchObject({
      status: 'unverified',
      note: '标注为符合，但未填写证据，按未核实处理。',
    });
  });

  it('never reads an unparsed check state as eligible and keeps the real follow-up in the report', () => {
    const sample = sampleWorkspace();
    const service = serviceOf(sample, 'svc-migration');
    const target = caseOf(sample, 'case-east');
    const unparsedState = {
      state: 'unknown',
      evidence: '客户侧对接人信息待确认',
    } as unknown as CustomerCase['checks'][string];
    const broken: CustomerCase = {
      ...target,
      checks: {
        ...target.checks,
        'req-migration-owner': unparsedState,
      },
    };

    const advice = advise(service, broken);

    expect(advice.verdict).toBe('incomplete');
    expect(advice.unverifiedCount).toBe(1);
    expect(advice.items[2]).toMatchObject({
      status: 'unverified',
      evidence: '客户侧对接人信息待确认',
      note: '核对状态无法识别，按未核实处理。',
    });
    expect(advice.followUp).toBe(service.followUp.trim());
    expect(advice.source).toBe(service.source.trim());

    const html = recommendationDocument(service, broken, advice, 'sample');
    expect(html).toContain('提交迁移评估表');
    expect(html).toContain('客户侧对接人信息待确认');
    expect(html).toContain('核对状态无法识别，按未核实处理。');
  });

  it('blocks incomplete catalogue and case data with explicit messages', () => {
    const sample = sampleWorkspace();
    const broken: Workspace = {
      ...sample,
      services: sample.services.map((service) =>
        service.id === 'svc-migration'
          ? {
              ...service,
              requirements: service.requirements.map((requirement, index) =>
                index === 0 ? { ...requirement, source: '' } : requirement,
              ),
            }
          : service,
      ),
      cases: sample.cases.map((customerCase) =>
        customerCase.id === 'case-east' ? { ...customerCase, customer: '  ' } : customerCase,
      ),
    };
    const review = reviewWorkspace(broken);

    expect(review.valid).toBe(false);
    expect(review.errors).toEqual(
      expect.arrayContaining([
        '「数据迁移与初始化」的第 1 项适用条件缺少依据出处。',
        '客户案例 1 缺少客户名称。',
      ]),
    );
    expect(
      recommendationErrors(serviceOf(sample, 'svc-migration'), caseOf(sample, 'case-east')),
    ).toEqual([]);
    expect(
      recommendationErrors(serviceOf(broken, 'svc-migration'), caseOf(broken, 'case-east')),
    ).toEqual(
      expect.arrayContaining(['请先填写客户名称。', '请先填写第 1 项适用条件的依据出处。']),
    );
  });

  it('exports unverified evidence with its sources and escapes every user value', () => {
    const sample = sampleWorkspace();
    const service: Service = {
      ...serviceOf(sample, 'svc-migration'),
      name: '迁移 <快速> 通道',
    };
    const customerCase: CustomerCase = {
      ...caseOf(sample, 'case-east'),
      customer: '华东 <&> 集团',
      notes: '客户说 <script>alert(1)</script>',
    };
    const advice = advise(service, customerCase);
    const html = recommendationDocument(service, customerCase, advice, 'sample');

    expect(advice.verdict).toBe('incomplete');
    expect(html).toContain('未核实');
    expect(html).toContain('交付手册 · 3.1');
    expect(html).toContain('CRM 合同 HT-2026-018');
    expect(html).toContain('提交迁移评估表');
    expect(html).toContain('华东 &lt;&amp;&gt; 集团');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('示例数据（虚构）');
    expect(recommendationFileName(service, customerCase)).toBe(
      '增值服务建议-华东 _&_ 集团-迁移 _快速_ 通道.html',
    );
  });

  it('rejects unsupported versions, duplicate identifiers and orphaned checks', () => {
    const sample = sampleWorkspace();

    expect(() => decodeWorkspace({ ...data(sample), version: 2 })).toThrow(
      '无法读取此版本的增值服务记录',
    );
    expect(() =>
      decodeWorkspace({
        ...data(sample),
        services: [serviceOf(sample, 'svc-migration'), serviceOf(sample, 'svc-migration')],
      }),
    ).toThrow('无法读取此版本的增值服务记录');
    expect(() =>
      decodeWorkspace({
        ...data(sample),
        cases: [
          {
            ...caseOf(sample, 'case-east'),
            checks: { 'req-unknown': { state: 'met', evidence: '无来源' } },
          },
        ],
        activeCaseId: 'case-east',
      }),
    ).toThrow('无法读取此版本的增值服务记录');
    expect(() =>
      decodeWorkspace({
        ...data(sample),
        cases: [
          {
            ...caseOf(sample, 'case-east'),
            checks: {
              'req-migration-owner': { state: 'unknown', evidence: '状态已损坏' },
            },
          },
        ],
        activeCaseId: 'case-east',
      }),
    ).toThrow('无法读取此版本的增值服务记录');
    expect(() =>
      decodeWorkspace({
        ...data(sample),
        services: [],
        cases: [],
        activeServiceId: 'svc-migration',
        activeCaseId: '',
      }),
    ).toThrow('无法读取此版本的增值服务记录');
  });
});
