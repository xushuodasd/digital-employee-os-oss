import { newId } from '../../shell/id';

export const MAX_SERVICES = 12;
export const MAX_CASES = 10;
export const MAX_REQUIREMENTS = 10;
export const MAX_NAME = 80;
export const MAX_SUMMARY = 600;
export const MAX_LABEL = 160;
export const MAX_SOURCE = 240;
export const MAX_FOLLOW_UP = 800;
export const MAX_CUSTOMER = 80;
export const MAX_EVIDENCE = 400;
export const MAX_NOTES = 4000;

export const TIERS = ['基础版', '标准版', '专业版', '旗舰版'] as const;
export type Tier = (typeof TIERS)[number];
export const UNCONFIRMED_TIER = '待确认';
export type CaseTier = Tier | typeof UNCONFIRMED_TIER;

export type CheckState = 'met' | 'unmet' | 'unverified';
export type CaseCheck = { state: CheckState; evidence: string };
export type Requirement = { id: string; label: string; source: string };
export type Service = {
  id: string;
  name: string;
  summary: string;
  tiers: Tier[];
  requirements: Requirement[];
  followUp: string;
  source: string;
};
export type CustomerCase = {
  id: string;
  customer: string;
  tier: CaseTier;
  checks: Record<string, CaseCheck>;
  notes: string;
};
export type Fixture = 'sample' | 'user';
export type Workspace = {
  version: 1;
  fixture: Fixture;
  services: Service[];
  cases: CustomerCase[];
  activeServiceId: string;
  activeCaseId: string;
};

export const WORKSPACE_VERSION = 1 as const;
const READ_ERROR = '无法读取此版本的增值服务记录，请重新加载。';
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;

export function isTier(value: unknown): value is Tier {
  return typeof value === 'string' && (TIERS as readonly string[]).includes(value);
}

function isCaseTier(value: unknown): value is CaseTier {
  return value === UNCONFIRMED_TIER || isTier(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function required(value: unknown, limit: number): value is string {
  return bounded(value, limit) && value.trim().length > 0;
}

function supportedId(value: unknown): value is string {
  return required(value, 64) && idPattern.test(value);
}

export function newRequirement(): Requirement {
  return { id: newId(), label: '', source: '' };
}

export function newService(): Service {
  return {
    id: newId(),
    name: '',
    summary: '',
    tiers: [],
    requirements: [],
    followUp: '',
    source: '',
  };
}

export function newCustomerCase(): CustomerCase {
  return { id: newId(), customer: '', tier: UNCONFIRMED_TIER, checks: {}, notes: '' };
}

export function emptyWorkspace(): Workspace {
  return {
    version: WORKSPACE_VERSION,
    fixture: 'user',
    services: [],
    cases: [],
    activeServiceId: '',
    activeCaseId: '',
  };
}

function check(state: CheckState, evidence = ''): CaseCheck {
  return { state, evidence };
}

/**
 * Fictional sample data. It is labelled `sample` in the workspace so the UI
 * and exports can state its provenance until the user marks it as their own.
 * The two non-happy paths are intentional: one case lacks evidence for a
 * required condition, and one sits below every service tier.
 */
export function sampleWorkspace(): Workspace {
  const services: Service[] = [
    {
      id: 'svc-success',
      name: '专属客户成功经理',
      summary: '为关键客户配置固定客户成功经理，覆盖季度业务回顾、续约协调与升级处理。',
      tiers: ['专业版', '旗舰版'],
      requirements: [
        {
          id: 'req-success-contract',
          label: '年度合同金额不低于 30 万元',
          source: '增值服务目录 V3 · 2.1',
        },
        {
          id: 'req-success-review',
          label: '已完成本年度业务目标对齐会',
          source: '增值服务目录 V3 · 2.2',
        },
        {
          id: 'req-success-account',
          label: '近 6 个月无逾期账款',
          source: '增值服务目录 V3 · 2.3',
        },
      ],
      followUp: '客户经理在 CRM 提交「客户成功经理」开通单，客户成功主管复核后 3 个工作日内指派。',
      source: '增值服务目录 V3 · 2.4',
    },
    {
      id: 'svc-migration',
      name: '数据迁移与初始化',
      summary: '将客户历史数据迁入当前工作区，包含字段映射、试迁和结果核对。',
      tiers: ['标准版', '专业版', '旗舰版'],
      requirements: [
        {
          id: 'req-migration-contract',
          label: '合同处于有效期内',
          source: '交付手册 · 3.1',
        },
        {
          id: 'req-migration-fields',
          label: '已提供源系统字段清单',
          source: '交付手册 · 3.2',
        },
        {
          id: 'req-migration-owner',
          label: '客户侧已指定迁移对接人',
          source: '交付手册 · 3.3',
        },
      ],
      followUp: '提交迁移评估表，交付团队在 2 个工作日内排期，双方确认迁移窗口后执行。',
      source: '交付手册 · 3.5',
    },
    {
      id: 'svc-retention',
      name: '延长数据保留期',
      summary: '在标准保留期之外延长归档数据保留时间，适用于有审计或追溯要求的客户。',
      tiers: ['专业版', '旗舰版'],
      requirements: [
        {
          id: 'req-retention-audit',
          label: '已通过本年度安全评估',
          source: '安全服务目录 · 1.4',
        },
        {
          id: 'req-retention-payment',
          label: '无未结清的增值服务费用',
          source: '安全服务目录 · 1.5',
        },
      ],
      followUp: '客户经理提交延期申请，安全合规确认后由运维调整保留策略并回执。',
      source: '安全服务目录 · 1.6',
    },
    {
      id: 'svc-api',
      name: '高级 API 配额包',
      summary: '为高并发集成场景追加接口调用额度，并附接口使用复盘。',
      tiers: ['旗舰版'],
      requirements: [
        {
          id: 'req-api-volume',
          label: '近 30 天调用量达到当前配额的 80%',
          source: '开放平台服务说明 · 4.2',
        },
        {
          id: 'req-api-security',
          label: '已完成接口安全评审',
          source: '开放平台服务说明 · 4.3',
        },
      ],
      followUp: '在开放平台提交配额申请，平台组完成容量评估后于下个计费周期生效。',
      source: '开放平台服务说明 · 4.4',
    },
  ];

  const cases: CustomerCase[] = [
    {
      id: 'case-east',
      customer: '华东精密制造集团（示例）',
      tier: '标准版',
      checks: {
        'req-migration-contract': check('met', 'CRM 合同 HT-2026-018，有效期至 2027-06-30'),
        'req-migration-fields': check('met', '客户邮件附件《源系统字段清单 v2》'),
        'req-migration-owner': check('unverified'),
        'req-success-contract': check('met', '年度合同 42 万元'),
        'req-success-review': check('unverified'),
        'req-success-account': check('met'),
      },
      notes:
        '2026-03-18 电话回访：客户计划二季度完成历史工单迁移，希望在 4 月底前完成试迁。对接人待客户确认。',
    },
    {
      id: 'case-northwest',
      customer: '西北文旅发展有限公司（示例）',
      tier: '基础版',
      checks: {
        'req-migration-contract': check('met', '合同 NW-2025-77 续签中'),
        'req-migration-fields': check('unmet', '客户尚未提供字段清单'),
        'req-migration-owner': check('met', '信息中心王工'),
      },
      notes: '2026-03-12 客户希望先做数据迁移，但当前为基础版且合同续签未完成，需转售前评估升级。',
    },
    {
      id: 'case-health',
      customer: '星海医疗科技（示例）',
      tier: '旗舰版',
      checks: {
        'req-success-contract': check('met', 'CRM 合同 HX-2026-031，年度 68 万元'),
        'req-success-review': check('met', '2026-02-20 业务目标对齐会纪要已归档'),
        'req-success-account': check('met', '财务对账单显示无逾期'),
        'req-migration-contract': check('met', '合同 HX-2026-031 有效期至 2027-03-31'),
        'req-migration-fields': check('met', '信息中心已提交字段清单'),
        'req-migration-owner': check('met', '信息中心李经理'),
      },
      notes: '2026-03-20 季度回顾：客户希望本季度内启用专属客户成功经理。',
    },
  ];

  return {
    version: WORKSPACE_VERSION,
    fixture: 'sample',
    services,
    cases,
    activeServiceId: 'svc-migration',
    activeCaseId: 'case-east',
  };
}

export type Review = { workspace: Workspace; errors: string[]; valid: boolean };

/**
 * Trims editable text, removes checks for deleted conditions and verifies the
 * exact payload through `decodeWorkspace` before the caller can save it.
 */
export function reviewWorkspace(draft: Workspace): Review {
  const errors: string[] = [];
  const serviceIds = new Set<string>();
  const requirementIds = new Set<string>();

  const services = draft.services.map((service, serviceIndex) => {
    const name = service.name.trim();
    const display = name || `服务 ${serviceIndex + 1}`;
    if (!name) errors.push(`服务 ${serviceIndex + 1} 缺少服务名称。`);
    if (!serviceIds.has(service.id)) serviceIds.add(service.id);

    const tiers = TIERS.filter((tier) => service.tiers.includes(tier));
    if (!tiers.length) errors.push(`「${display}」至少选择一个适用层级。`);

    const source = service.source.trim();
    if (!source) errors.push(`「${display}」缺少依据出处。`);

    const followUp = service.followUp.trim();
    if (!followUp) errors.push(`「${display}」缺少办理路径。`);

    const requirements = service.requirements.map((requirement, index) => {
      const label = requirement.label.trim();
      const requirementSource = requirement.source.trim();
      if (!label) errors.push(`「${display}」的第 ${index + 1} 项适用条件缺少说明。`);
      if (!requirementSource) {
        errors.push(`「${display}」的第 ${index + 1} 项适用条件缺少依据出处。`);
      }
      if (!requirementIds.has(requirement.id)) requirementIds.add(requirement.id);
      return { id: requirement.id, label, source: requirementSource };
    });

    return {
      id: service.id,
      name,
      summary: service.summary.trim(),
      tiers,
      requirements,
      followUp,
      source,
    };
  });

  if (serviceIds.size !== services.length) errors.push('服务目录中存在重复的服务标识。');
  if (
    requirementIds.size !== services.reduce((sum, service) => sum + service.requirements.length, 0)
  ) {
    errors.push('服务目录中存在重复的适用条件标识。');
  }

  const caseIds = new Set<string>();
  const cases = draft.cases.map((customerCase, index) => {
    const customer = customerCase.customer.trim();
    if (!customer) errors.push(`客户案例 ${index + 1} 缺少客户名称。`);
    caseIds.add(customerCase.id);

    const checks: Record<string, CaseCheck> = {};
    for (const [requirementId, entry] of Object.entries(customerCase.checks)) {
      if (!requirementIds.has(requirementId)) continue;
      checks[requirementId] = { state: entry.state, evidence: entry.evidence.trim() };
    }

    return {
      id: customerCase.id,
      customer,
      tier: customerCase.tier,
      checks,
      notes: customerCase.notes.trim(),
    };
  });

  if (caseIds.size !== cases.length) errors.push('客户案例中存在重复的案例标识。');

  const activeServiceId = services.some((service) => service.id === draft.activeServiceId)
    ? draft.activeServiceId
    : (services[0]?.id ?? '');
  const activeCaseId = cases.some((customerCase) => customerCase.id === draft.activeCaseId)
    ? draft.activeCaseId
    : (cases[0]?.id ?? '');

  const workspace: Workspace = {
    version: WORKSPACE_VERSION,
    fixture: draft.fixture,
    services,
    cases,
    activeServiceId,
    activeCaseId,
  };

  if (!errors.length) {
    try {
      decodeWorkspace(workspace as unknown as Record<string, unknown>);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : READ_ERROR);
    }
  }

  return { workspace, errors, valid: errors.length === 0 };
}

function decodeService(value: unknown): Service | null {
  if (!isRecord(value)) return null;
  const { id, name, summary, tiers, requirements, followUp, source } = value;
  if (
    !supportedId(id) ||
    !required(name, MAX_NAME) ||
    !bounded(summary, MAX_SUMMARY) ||
    !Array.isArray(tiers) ||
    tiers.length === 0 ||
    tiers.length > TIERS.length ||
    !Array.isArray(requirements) ||
    requirements.length > MAX_REQUIREMENTS ||
    !required(followUp, MAX_FOLLOW_UP) ||
    !required(source, MAX_SOURCE)
  ) {
    return null;
  }

  const tierList: Tier[] = [];
  for (const tier of tiers) {
    if (!isTier(tier) || tierList.includes(tier)) return null;
    tierList.push(tier);
  }

  const requirementList: Requirement[] = [];
  const ids = new Set<string>();
  for (const item of requirements) {
    if (!isRecord(item)) return null;
    const { id: requirementId, label, source: requirementSource } = item;
    if (
      !supportedId(requirementId) ||
      !required(label, MAX_LABEL) ||
      !required(requirementSource, MAX_SOURCE) ||
      ids.has(requirementId)
    ) {
      return null;
    }
    ids.add(requirementId);
    requirementList.push({ id: requirementId, label, source: requirementSource });
  }

  return {
    id,
    name,
    summary,
    tiers: tierList,
    requirements: requirementList,
    followUp,
    source,
  };
}

function decodeChecks(value: unknown, allowed: Set<string>): Record<string, CaseCheck> | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_SERVICES * MAX_REQUIREMENTS) return null;

  const checks: Record<string, CaseCheck> = {};
  for (const [requirementId, entry] of entries) {
    if (!idPattern.test(requirementId) || !allowed.has(requirementId) || !isRecord(entry)) {
      return null;
    }
    const { state, evidence } = entry;
    if (state !== 'met' && state !== 'unmet' && state !== 'unverified') return null;
    if (!bounded(evidence, MAX_EVIDENCE)) return null;
    checks[requirementId] = { state, evidence };
  }
  return checks;
}

function decodeCase(value: unknown, allowed: Set<string>): CustomerCase | null {
  if (!isRecord(value)) return null;
  const { id, customer, tier, checks, notes } = value;
  if (
    !supportedId(id) ||
    !required(customer, MAX_CUSTOMER) ||
    !isCaseTier(tier) ||
    !bounded(notes, MAX_NOTES)
  ) {
    return null;
  }
  const decodedChecks = decodeChecks(checks, allowed);
  if (!decodedChecks) return null;
  return { id, customer, tier, checks: decodedChecks, notes };
}

export function decodeWorkspace(data: Record<string, unknown>): Workspace {
  if (!Object.keys(data).length) return emptyWorkspace();

  const { version, fixture, services, cases, activeServiceId, activeCaseId } = data;
  if (version !== WORKSPACE_VERSION) throw new Error(READ_ERROR);
  if (fixture !== 'sample' && fixture !== 'user') throw new Error(READ_ERROR);
  if (!Array.isArray(services) || services.length > MAX_SERVICES) throw new Error(READ_ERROR);
  if (!Array.isArray(cases) || cases.length > MAX_CASES) throw new Error(READ_ERROR);
  if (typeof activeServiceId !== 'string' || typeof activeCaseId !== 'string') {
    throw new Error(READ_ERROR);
  }

  const decodedServices: Service[] = [];
  const serviceIds = new Set<string>();
  const requirementIds = new Set<string>();
  for (const raw of services) {
    const service = decodeService(raw);
    if (!service || serviceIds.has(service.id)) throw new Error(READ_ERROR);
    for (const requirement of service.requirements) {
      if (requirementIds.has(requirement.id)) throw new Error(READ_ERROR);
      requirementIds.add(requirement.id);
    }
    serviceIds.add(service.id);
    decodedServices.push(service);
  }

  const decodedCases: CustomerCase[] = [];
  const caseIds = new Set<string>();
  for (const raw of cases) {
    const customerCase = decodeCase(raw, requirementIds);
    if (!customerCase || caseIds.has(customerCase.id)) throw new Error(READ_ERROR);
    caseIds.add(customerCase.id);
    decodedCases.push(customerCase);
  }

  if (decodedServices.length ? !serviceIds.has(activeServiceId) : activeServiceId !== '') {
    throw new Error(READ_ERROR);
  }
  if (decodedCases.length ? !caseIds.has(activeCaseId) : activeCaseId !== '') {
    throw new Error(READ_ERROR);
  }

  return {
    version: WORKSPACE_VERSION,
    fixture,
    services: decodedServices,
    cases: decodedCases,
    activeServiceId,
    activeCaseId,
  };
}

export type AdviceVerdict = 'eligible' | 'incomplete' | 'incompatible';
export type AdviceStatus = 'met' | 'unmet' | 'unverified';
export type AdviceItem = {
  id: string;
  label: string;
  source: string;
  status: AdviceStatus;
  evidence: string;
  note: string;
};
export type Advice = {
  verdict: AdviceVerdict;
  headline: string;
  tierNote: string;
  tierStatus: AdviceStatus;
  items: AdviceItem[];
  unverifiedCount: number;
  followUp: string;
  source: string;
  serviceName: string;
  customerName: string;
  tier: CaseTier;
};

export function advise(service: Service, customerCase: CustomerCase): Advice {
  const serviceName = service.name.trim() || '未命名服务';
  const customerName = customerCase.customer.trim() || '未填写客户';
  const tier = customerCase.tier;
  const tierKnown = isTier(tier);
  const tierEligible = isTier(tier) && service.tiers.includes(tier);
  const tierMismatch = service.tiers.length > 0 && tierKnown && !tierEligible;
  const tierStatus: AdviceStatus =
    !service.tiers.length || !tierKnown ? 'unverified' : tierEligible ? 'met' : 'unmet';

  const items: AdviceItem[] = service.requirements.map((requirement) => {
    const label = requirement.label.trim() || '未填写条件的说明';
    const source = requirement.source.trim();
    const entry = customerCase.checks[requirement.id];
    // The saved workspace is decoded before use, but advice is also generated
    // from the live draft. Treat any state that failed to parse or is unknown as
    // unverified so a broken criterion can never be read as eligible.
    const state: string | undefined = entry?.state;
    const evidence = typeof entry?.evidence === 'string' ? entry.evidence.trim() : '';
    let status: AdviceStatus;
    let note = '';

    if (!entry || state === 'unverified') {
      status = 'unverified';
      note = evidence ? '已记录证据，尚未核实。' : '尚未核实。';
    } else if (state === 'unmet') {
      status = 'unmet';
    } else if (state !== 'met') {
      status = 'unverified';
      note = '核对状态无法识别，按未核实处理。';
    } else if (!evidence) {
      status = 'unverified';
      note = '标注为符合，但未填写证据，按未核实处理。';
    } else {
      status = 'met';
    }

    return {
      id: requirement.id,
      label,
      source,
      status,
      evidence,
      note,
    };
  });

  const hasUnmet = items.some((item) => item.status === 'unmet');
  const unverifiedCount = items.filter((item) => item.status === 'unverified').length;
  let verdict: AdviceVerdict;
  if (tierMismatch || hasUnmet) {
    verdict = 'incompatible';
  } else if (!service.tiers.length || !tierKnown || unverifiedCount > 0) {
    verdict = 'incomplete';
  } else {
    verdict = 'eligible';
  }

  let headline: string;
  if (verdict === 'eligible') {
    headline = `符合条件，可以办理「${serviceName}」。`;
  } else if (verdict === 'incompatible') {
    headline = tierMismatch
      ? `客户层级不在「${serviceName}」的适用范围内。`
      : `当前案例不满足「${serviceName}」的办理条件。`;
  } else {
    headline = `信息还不完整，补齐并核实依据后可判断「${serviceName}」是否可办理。`;
  }

  let tierNote: string;
  if (!service.tiers.length) {
    tierNote = '服务目录尚未设置适用层级。';
  } else if (!tierKnown) {
    tierNote = '客户当前层级待确认，请先核对客户档案。';
  } else if (!tierEligible) {
    tierNote = `客户当前为「${tier}」，该服务仅向 ${service.tiers.join('、')} 开放。`;
  } else {
    tierNote = `客户当前「${tier}」在适用层级范围内。`;
  }

  return {
    verdict,
    headline,
    tierNote,
    tierStatus,
    items,
    unverifiedCount,
    followUp: service.followUp.trim(),
    source: service.source.trim(),
    serviceName,
    customerName,
    tier,
  };
}

/** Blocks export of a recommendation whose own source data is incomplete. */
export function recommendationErrors(service: Service, customerCase: CustomerCase): string[] {
  const errors: string[] = [];
  if (!customerCase.customer.trim()) errors.push('请先填写客户名称。');
  if (!service.name.trim()) errors.push('请先填写服务名称。');
  if (!service.tiers.length) errors.push('请先为服务选择至少一个适用层级。');
  if (!service.source.trim()) errors.push('请先填写服务的依据出处。');
  if (!service.followUp.trim()) errors.push('请先填写办理路径。');
  service.requirements.forEach((requirement, index) => {
    if (!requirement.label.trim()) errors.push(`请先填写第 ${index + 1} 项适用条件。`);
    if (!requirement.source.trim()) {
      errors.push(`请先填写第 ${index + 1} 项适用条件的依据出处。`);
    }
  });
  return errors;
}
