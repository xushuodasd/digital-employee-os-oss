import { lazy } from 'react';
import { Megaphone } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const adOperationsAppId = 'official-ad-operations';

export default {
  id: adOperationsAppId,
  name: '电商投流数字员工',
  description: '导入投放明细，对比费用与成交变化，试算调整并导出复盘报告',
  category: '营销',
  icon: Megaphone,
  accent: '#0f6f66',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 760 },
  minSize: { w: 320, h: 380 },
  singleton: true,
} satisfies AppDefinition;
