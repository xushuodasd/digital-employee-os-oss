import { lazy } from 'react';
import { Globe } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const geoAppId = 'official-geo';

export default {
  id: geoAppId,
  name: 'GEO 员工',
  description: '用产品材料与页面原文建立问题引用地图，核对缺口和来源口径并导出优化清单',
  category: '营销',
  icon: Globe,
  accent: '#14485a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 760 },
  minSize: { w: 320, h: 360 },
  singleton: true,
} satisfies AppDefinition;
