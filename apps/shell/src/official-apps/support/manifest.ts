import { lazy } from 'react';
import { Headset } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const supportAppId = 'official-support';

export default {
  id: supportAppId,
  name: '客服员工',
  description: '核对订单与知识库，答复工单或记录转办并导出升级单',
  category: '客户服务',
  icon: Headset,
  accent: '#0f766e',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1200, h: 780 },
  minSize: { w: 360, h: 360 },
  singleton: true,
} satisfies AppDefinition;
