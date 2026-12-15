import { lazy } from 'react';
import { Megaphone } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const campaignAppId = 'official-campaign';

export default {
  id: campaignAppId,
  name: '投放员工',
  description: '管理活动邀约、分发与待交接线索，输出待发内容与处理记录',
  category: '营销',
  icon: Megaphone,
  accent: '#a94d2b',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 780 },
  minSize: { w: 320, h: 380 },
  singleton: true,
} satisfies AppDefinition;
