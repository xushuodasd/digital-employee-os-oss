import type {
  ApiPilotCreditRequest,
  ApiPilotInvite,
  ApiPilotStatus,
  ApiPilotTier,
} from '../api/client';

export const pilotTierLabels: Record<ApiPilotTier, string> = {
  trial: '体验版',
  personal: '个人通行证',
  team: '团队通行证',
};

export const pilotGrantDefaults: Record<ApiPilotTier, number> = {
  trial: 200,
  personal: 2_000,
  team: 8_000,
};

export const pilotStatusLabels: Record<ApiPilotStatus['status'], string> = {
  uninvited: '尚未开通',
  invited: '待兑换',
  active: '内测中',
  expired: '内测已到期',
};

export const pilotInviteLabels: Record<ApiPilotInvite['status'], string> = {
  issued: '待兑换',
  redeemed: '已兑换',
  revoked: '已撤销',
  expired: '已过期',
};

export const pilotRequestLabels: Record<ApiPilotCreditRequest['status'], string> = {
  pending: '待审核',
  approved: '已发放',
  rejected: '已驳回',
};

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function pilotDate(value: string) {
  return dateFormat.format(new Date(value));
}
