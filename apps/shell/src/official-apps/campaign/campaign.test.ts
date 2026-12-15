import { describe, expect, it } from 'vitest';
import {
  campaignFingerprint,
  decodeCampaign,
  draftFromLead,
  emptyLeadDraft,
  reviewLead,
  reviewMaterial,
  verifyCampaign,
  type Campaign,
  type CampaignLead,
  type CampaignMaterial,
  type LeadDraft,
} from './campaign';
import {
  materialDocument,
  materialFileName,
  taskFileName,
  taskSheetDocument,
} from './campaignDocument';

const baseDraft: LeadDraft = {
  ...emptyLeadDraft(),
  contactName: '林晓',
  company: '远山书店',
  channel: '短信',
  recipient: '138 0013 8000',
  consent: '已同意',
  status: '已邀约',
  source: '园区展会',
  assignee: '王敏',
  nextActionAt: '2030-01-02T10:30',
  note: '希望了解联合会员方案',
};

function makeLead(overrides: Partial<LeadDraft> = {}): CampaignLead {
  const review = reviewLead({ ...baseDraft, ...overrides }, []);
  if (!review.value) throw new Error(`fixture invalid: ${JSON.stringify(review.errors)}`);
  return review.value;
}

function makeMaterial(): CampaignMaterial {
  const review = reviewMaterial({
    title: '暖场短信',
    channel: '短信',
    body: '诚邀参加秋季选品会。\n请回复确认到场时间。',
  });
  if (!review.value) throw new Error(`fixture invalid: ${JSON.stringify(review.errors)}`);
  return review.value;
}

function makeCampaign(): Campaign {
  return { version: 1, name: '秋季园区招商', leads: [makeLead()], materials: [makeMaterial()] };
}

describe('campaign queue validation', () => {
  it('requires a recipient and rejects duplicate recipients on the same channel', () => {
    const missing = reviewLead({ ...baseDraft, recipient: '' }, []);
    expect(missing.value).toBeNull();
    expect(missing.errors.recipient).toContain('请填写收件人');

    const existing = makeLead();
    const duplicate = reviewLead({ ...draftFromLead(existing), recipient: '13800138000' }, [
      existing,
    ]);
    expect(duplicate.value).toBeNull();
    expect(duplicate.errors.recipient).toContain('同一渠道下已存在相同收件人');
    expect(duplicate.errors.recipient).toContain('林晓');

    const selfEdit = reviewLead(draftFromLead(existing), [existing], existing.id);
    expect(selfEdit.errors).toEqual({});
    expect(selfEdit.value).toMatchObject({ id: existing.id, recipient: '138 0013 8000' });
  });

  it('does not record an invited state without consent and a timed next action', () => {
    const noConsent = reviewLead(
      { ...baseDraft, consent: '待确认', nextActionAt: '2030-01-02T10:30' },
      [],
    );
    expect(noConsent.value).toBeNull();
    expect(noConsent.errors.consent).toContain('已同意联系');

    const noTime = reviewLead({ ...baseDraft, nextActionAt: '' }, []);
    expect(noTime.value).toBeNull();
    expect(noTime.errors.nextActionAt).toContain('下次动作时间');

    const badTime = reviewLead({ ...baseDraft, nextActionAt: '2030-02-30T10:30' }, []);
    expect(badTime.value).toBeNull();
    expect(badTime.errors.nextActionAt).toContain('格式有误');
  });

  it('trims and bounds material drafts before they become part of the activity', () => {
    const blank = reviewMaterial({ title: '  ', channel: '邮件', body: '' });
    expect(blank.value).toBeNull();
    expect(blank.errors).toMatchObject({ title: expect.any(String), body: expect.any(String) });

    const material = reviewMaterial({ title: ' 参展邀请 ', channel: '邮件', body: ' 您好 ' });
    expect(material.value).toMatchObject({
      title: '参展邀请',
      channel: '邮件',
      body: '您好',
    });
  });
});

describe('campaign persistence schema', () => {
  it('round-trips the versioned payload and rejects unsupported or duplicate data', () => {
    const campaign = makeCampaign();
    const payload = JSON.parse(JSON.stringify(campaign)) as Record<string, unknown>;
    expect(decodeCampaign(payload)).toEqual(campaign);

    expect(() => decodeCampaign({ ...payload, version: 2 })).toThrow('活动数据');
    expect(() => decodeCampaign({ ...payload, name: ' ' })).toThrow('活动数据');

    const duplicate = JSON.parse(
      JSON.stringify({ ...campaign, leads: [campaign.leads[0], { ...makeLead(), id: 'second' }] }),
    ) as Record<string, unknown>;
    expect(() => decodeCampaign(duplicate)).toThrow('活动数据');
  });

  it('validates the exact save payload against the same decoder', () => {
    const campaign = makeCampaign();
    expect(verifyCampaign(campaign).campaign).toEqual(campaign);
    expect(verifyCampaign({ ...campaign, name: '' }).campaign).toBeNull();

    const reordered: Campaign = {
      materials: campaign.materials,
      name: campaign.name,
      leads: campaign.leads.map((lead) => ({ ...lead })),
      version: 1,
    };
    expect(campaignFingerprint(reordered)).toBe(campaignFingerprint(campaign));
  });
});

describe('local exports', () => {
  it('escapes material and task content into self-contained HTML files', () => {
    const material = {
      id: 'material-1',
      title: '秋季 <选品> 邀请',
      channel: '邮件' as const,
      body: '第一行\n<script>alert(1)</script>',
    };
    const materialSource = materialDocument('秋季 <活动>', material);
    const materialPage = new DOMParser().parseFromString(materialSource, 'text/html');
    expect(materialPage.querySelector('script')).toBeNull();
    expect(materialPage.body.textContent).toContain('秋季 <选品> 邀请');
    expect(materialPage.body.textContent).toContain('<script>alert(1)</script>');
    expect(materialPage.body.textContent).toContain('未发送');
    expect(materialPage.body.textContent).toContain('秋季 <活动>');
    expect(materialFileName('暖场/短信')).toBe('分发稿-暖场_短信.html');

    const task = taskSheetDocument({
      version: 1,
      name: '秋季 <园区> 招商',
      leads: [makeLead({ note: '<b>加急</b>' })],
      materials: [makeMaterial()],
    });
    const taskPage = new DOMParser().parseFromString(task, 'text/html');
    expect(taskPage.querySelector('script')).toBeNull();
    expect(taskPage.querySelector('b')).toBeNull();
    expect(taskPage.body.textContent).toContain('<b>加急</b>');
    expect(taskPage.body.textContent).toContain('林晓');
    expect(taskPage.body.textContent).toContain('已邀约');
    expect(taskPage.body.textContent).toContain('王敏');
    expect(taskFileName('秋季 <园区> 招商')).toBe('跟进任务-秋季 _园区_ 招商.html');
  });
});
