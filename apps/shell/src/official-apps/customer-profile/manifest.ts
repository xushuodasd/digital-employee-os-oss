import { lazy } from 'react';
import { UserSearch } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const customerProfileAppId = 'official-customer-profile';

export default {
  id: customerProfileAppId,
  name: '客户画像分析器',
  description: '从会话原文标注需求、购买信号与待确认项，保存可追溯的客户画像',
  category: '销售',
  icon: UserSearch,
  accent: '#9c4a1f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 760 },
  minSize: { w: 320, h: 320 },
  singleton: true,
} satisfies AppDefinition;
