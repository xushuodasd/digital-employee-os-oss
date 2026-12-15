import { newId } from '../../shell/id';

export const CHANNELS = ['短信', '邮件', '企业微信'] as const;
export type Channel = (typeof CHANNELS)[number];

export const CONSENTS = ['已同意', '待确认', '拒绝联系'] as const;
export type Consent = (typeof CONSENTS)[number];

export const LEAD_STATUSES = ['待邀约', '已邀约', '待跟进', '已转交'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const MAX_LEADS = 60;
export const MAX_MATERIALS = 6;
export const MAX_CAMPAIGN_NAME = 80;
export const MAX_CONTACT_NAME = 60;
export const MAX_COMPANY = 80;
export const MAX_RECIPIENT = 120;
export const MAX_SOURCE = 120;
export const MAX_ASSIGNEE = 40;
export const MAX_LEAD_NOTE = 500;
export const MAX_MATERIAL_TITLE = 100;
export const MAX_MATERIAL_BODY = 4000;
export const MAX_ID = 64;

export type CampaignLead = {
  id: string;
  contactName: string;
  company: string;
  channel: Channel;
  recipient: string;
  consent: Consent;
  status: LeadStatus;
  source: string;
  assignee: string;
  nextActionAt: string;
  note: string;
};

export type CampaignMaterial = {
  id: string;
  title: string;
  channel: Channel;
  body: string;
};

export type Campaign = {
  version: 1;
  name: string;
  leads: CampaignLead[];
  materials: CampaignMaterial[];
};

export type LeadDraft = Omit<CampaignLead, 'id'>;
export type MaterialDraft = Omit<CampaignMaterial, 'id'>;

export type Review<T> = {
  value: T | null;
  errors: Record<string, string>;
};

const INVALID_DATA = '活动数据不完整或版本不受支持，请重新加载。';
const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function emptyCampaign(): Campaign {
  return { version: 1, name: '新建投放活动', leads: [], materials: [] };
}

export function emptyLeadDraft(): LeadDraft {
  return {
    contactName: '',
    company: '',
    channel: '短信',
    recipient: '',
    consent: '待确认',
    status: '待邀约',
    source: '',
    assignee: '',
    nextActionAt: '',
    note: '',
  };
}

export function emptyMaterialDraft(): MaterialDraft {
  return { title: '', channel: '短信', body: '' };
}

export function draftFromLead(lead: CampaignLead): LeadDraft {
  return {
    contactName: lead.contactName,
    company: lead.company,
    channel: lead.channel,
    recipient: lead.recipient,
    consent: lead.consent,
    status: lead.status,
    source: lead.source,
    assignee: lead.assignee,
    nextActionAt: lead.nextActionAt,
    note: lead.note,
  };
}

export function draftFromMaterial(material: CampaignMaterial): MaterialDraft {
  return { title: material.title, channel: material.channel, body: material.body };
}

export function isChannel(value: unknown): value is Channel {
  return typeof value === 'string' && (CHANNELS as readonly string[]).includes(value);
}

export function isConsent(value: unknown): value is Consent {
  return typeof value === 'string' && (CONSENTS as readonly string[]).includes(value);
}

export function isLeadStatus(value: unknown): value is LeadStatus {
  return typeof value === 'string' && (LEAD_STATUSES as readonly string[]).includes(value);
}

export function validLocalDateTime(value: string): boolean {
  const match = LOCAL_DATETIME.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const date = new Date(year, month - 1, day, hour, minute);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute
  );
}

export function parseActionTime(value: string): Date | null {
  if (!validLocalDateTime(value)) return null;
  const [datePart = '', timePart = ''] = value.split('T');
  const [year = 0, month = 0, day = 0] = datePart.split('-').map(Number);
  const [hour = 0, minute = 0] = timePart.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute);
}

export type DueState = 'none' | 'overdue' | 'today' | 'upcoming';

export function dueState(value: string, now = new Date()): DueState {
  const date = parseActionTime(value);
  if (!date) return 'none';
  if (date.getTime() < now.getTime()) return 'overdue';
  return date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
    ? 'today'
    : 'upcoming';
}

export function formatActionTime(value: string): string {
  if (!validLocalDateTime(value)) return '未安排';
  return `${value.slice(5, 7)}月${value.slice(8, 10)}日 ${value.slice(11, 16)}`;
}

export function recipientHint(channel: Channel): string {
  if (channel === '邮件') return '例如 name@example.com';
  if (channel === '企业微信') return '例如 wx_linxiao';
  return '例如 138 0013 8000';
}

export function normalizeRecipient(channel: Channel, recipient: string): string {
  const value = recipient.trim();
  if (channel === '邮件') return value.toLocaleLowerCase('en-US');
  if (channel === '短信') return value.replace(/[\s()（）-]/g, '');
  return value.toLocaleLowerCase('zh-CN');
}

export function recipientProblem(channel: Channel, recipient: string): string | null {
  const value = recipient.trim();
  if (!value) return '请填写收件人。';
  if (value.length > MAX_RECIPIENT) return '收件人不得超过 120 个字符。';
  if (channel === '邮件') {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
      ? null
      : '邮件渠道需填写有效邮箱，例如 name@example.com。';
  }
  if (channel === '短信') {
    const digits = value.replace(/\D/g, '');
    return /^\+?[\d\s()（）-]+$/.test(value) && digits.length >= 5 && digits.length <= 20
      ? null
      : '短信渠道需填写手机号或含区号的号码，例如 138 0013 8000。';
  }
  return value.length >= 2 && value.length <= 40 && !/\s/.test(value)
    ? null
    : '企业微信渠道需填写 2 至 40 位不含空格的企微号或账号。';
}

export function findDuplicateLead(
  leads: CampaignLead[],
  channel: Channel,
  recipient: string,
  ignoreId?: string,
): CampaignLead | undefined {
  const target = normalizeRecipient(channel, recipient);
  if (!target) return undefined;
  return leads.find(
    (lead) =>
      lead.id !== ignoreId &&
      lead.channel === channel &&
      normalizeRecipient(lead.channel, lead.recipient) === target,
  );
}

export function reviewLead(
  draft: LeadDraft,
  leads: CampaignLead[],
  editingId?: string,
): Review<CampaignLead> {
  const errors: Record<string, string> = {};
  const contactName = draft.contactName.trim();
  const company = draft.company.trim();
  const recipient = draft.recipient.trim();
  const source = draft.source.trim();
  const assignee = draft.assignee.trim();
  const nextActionAt = draft.nextActionAt.trim();
  const note = draft.note.trim();

  if (!contactName) errors.contactName = '请填写联系人。';
  else if (contactName.length > MAX_CONTACT_NAME) {
    errors.contactName = `联系人不得超过 ${MAX_CONTACT_NAME} 个字符。`;
  }
  if (company.length > MAX_COMPANY) {
    errors.company = `公司或机构不得超过 ${MAX_COMPANY} 个字符。`;
  }

  const recipientIssue = recipientProblem(draft.channel, recipient);
  if (recipientIssue) {
    errors.recipient = recipientIssue;
  } else {
    const duplicate = findDuplicateLead(leads, draft.channel, recipient, editingId);
    if (duplicate) {
      errors.recipient = `同一渠道下已存在相同收件人「${duplicate.contactName || '未命名联系人'}」。请合并线索或更换渠道。`;
    }
  }

  if (!assignee) errors.assignee = '请填写负责人。';
  else if (assignee.length > MAX_ASSIGNEE) {
    errors.assignee = `负责人不得超过 ${MAX_ASSIGNEE} 个字符。`;
  }
  if (source.length > MAX_SOURCE) {
    errors.source = `来源不得超过 ${MAX_SOURCE} 个字符。`;
  }
  if (note.length > MAX_LEAD_NOTE) {
    errors.note = `备注不得超过 ${MAX_LEAD_NOTE} 个字符。`;
  }
  if (nextActionAt && !validLocalDateTime(nextActionAt)) {
    errors.nextActionAt = '下次动作时间格式有误，请重新选择。';
  }

  const active = draft.status === '已邀约' || draft.status === '待跟进';
  if (active && draft.consent !== '已同意') {
    errors.consent = '记录邀约或跟进前，需确认联系人已同意联系。';
  }
  if (active && !nextActionAt) {
    errors.nextActionAt = '已邀约或待跟进的线索需填写下次动作时间。';
  }

  if (Object.keys(errors).length > 0) return { value: null, errors };

  return {
    value: {
      id: editingId ?? newId(),
      contactName,
      company,
      channel: draft.channel,
      recipient,
      consent: draft.consent,
      status: draft.status,
      source,
      assignee,
      nextActionAt,
      note,
    },
    errors,
  };
}

export function reviewMaterial(draft: MaterialDraft, editingId?: string): Review<CampaignMaterial> {
  const errors: Record<string, string> = {};
  const title = draft.title.trim();
  const body = draft.body.trim();

  if (!title) errors.title = '请填写分发稿标题。';
  else if (title.length > MAX_MATERIAL_TITLE) {
    errors.title = `分发稿标题不得超过 ${MAX_MATERIAL_TITLE} 个字符。`;
  }
  if (!body) errors.body = '请填写分发稿正文。';
  else if (body.length > MAX_MATERIAL_BODY) {
    errors.body = `分发稿正文不得超过 ${MAX_MATERIAL_BODY} 个字符。`;
  }
  if (!isChannel(draft.channel)) errors.channel = '请选择有效的分发渠道。';

  if (Object.keys(errors).length > 0) return { value: null, errors };

  return {
    value: { id: editingId ?? newId(), title, channel: draft.channel, body },
    errors,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function boundedText(value: unknown, max: number, required = false): value is string {
  return typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
}

function isCampaignLead(value: unknown): value is CampaignLead {
  if (!isRecord(value)) return false;
  const { id, contactName, company, channel, recipient, consent, status, source, assignee } = value;
  const { nextActionAt, note } = value;
  if (
    !boundedText(id, MAX_ID, true) ||
    !boundedText(contactName, MAX_CONTACT_NAME, true) ||
    !boundedText(company, MAX_COMPANY) ||
    !isChannel(channel) ||
    !boundedText(recipient, MAX_RECIPIENT, true) ||
    !isConsent(consent) ||
    !isLeadStatus(status) ||
    !boundedText(source, MAX_SOURCE) ||
    !boundedText(assignee, MAX_ASSIGNEE, true) ||
    typeof nextActionAt !== 'string' ||
    nextActionAt.length > 16 ||
    !boundedText(note, MAX_LEAD_NOTE)
  ) {
    return false;
  }
  if (nextActionAt && !validLocalDateTime(nextActionAt)) return false;
  if (recipientProblem(channel, recipient) !== null) return false;
  if ((status === '已邀约' || status === '待跟进') && (consent !== '已同意' || !nextActionAt)) {
    return false;
  }
  return true;
}

function isCampaignMaterial(value: unknown): value is CampaignMaterial {
  if (!isRecord(value)) return false;
  const { id, title, channel, body } = value;
  return (
    boundedText(id, MAX_ID, true) &&
    boundedText(title, MAX_MATERIAL_TITLE, true) &&
    isChannel(channel) &&
    boundedText(body, MAX_MATERIAL_BODY, true)
  );
}

export function decodeCampaign(data: Record<string, unknown>): Campaign {
  if (!isRecord(data)) throw new Error(INVALID_DATA);
  if (Object.keys(data).length === 0) return emptyCampaign();

  const { version, name, leads, materials } = data;
  if (version !== 1 || !boundedText(name, MAX_CAMPAIGN_NAME, true)) {
    throw new Error(INVALID_DATA);
  }
  if (!Array.isArray(leads) || leads.length > MAX_LEADS) throw new Error(INVALID_DATA);
  if (!Array.isArray(materials) || materials.length > MAX_MATERIALS) {
    throw new Error(INVALID_DATA);
  }

  const decodedLeads: CampaignLead[] = [];
  for (const entry of leads) {
    if (!isCampaignLead(entry)) throw new Error(INVALID_DATA);
    decodedLeads.push({
      id: entry.id,
      contactName: entry.contactName,
      company: entry.company,
      channel: entry.channel,
      recipient: entry.recipient,
      consent: entry.consent,
      status: entry.status,
      source: entry.source,
      assignee: entry.assignee,
      nextActionAt: entry.nextActionAt,
      note: entry.note,
    });
  }

  const decodedMaterials: CampaignMaterial[] = [];
  for (const entry of materials) {
    if (!isCampaignMaterial(entry)) throw new Error(INVALID_DATA);
    decodedMaterials.push({
      id: entry.id,
      title: entry.title,
      channel: entry.channel,
      body: entry.body,
    });
  }

  if (new Set(decodedLeads.map((lead) => lead.id)).size !== decodedLeads.length) {
    throw new Error(INVALID_DATA);
  }
  if (new Set(decodedMaterials.map((material) => material.id)).size !== decodedMaterials.length) {
    throw new Error(INVALID_DATA);
  }
  const recipients = new Set(
    decodedLeads.map(
      (lead) => `${lead.channel}:${normalizeRecipient(lead.channel, lead.recipient)}`,
    ),
  );
  if (recipients.size !== decodedLeads.length) throw new Error(INVALID_DATA);

  return { version: 1, name, leads: decodedLeads, materials: decodedMaterials };
}

/**
 * Validates the exact payload that will be written through the shared state
 * hook. The same decoder also reads the record back after a save or reload.
 */
export function verifyCampaign(campaign: Campaign): {
  campaign: Campaign | null;
  message: string | null;
} {
  try {
    const serialized = JSON.stringify(campaign);
    if (!serialized) throw new Error('活动数据无法序列化。');
    const payload = JSON.parse(serialized) as Record<string, unknown>;
    return { campaign: decodeCampaign(payload), message: null };
  } catch (failure) {
    return {
      campaign: null,
      message: failure instanceof Error ? failure.message : '活动数据未通过校验。',
    };
  }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      output[key] = stableValue(source[key]);
    }
    return output;
  }
  return value;
}

/** Key-order-independent comparison for the local draft and the saved record. */
export function campaignFingerprint(campaign: Campaign): string {
  return JSON.stringify(stableValue(campaign)) ?? '';
}
