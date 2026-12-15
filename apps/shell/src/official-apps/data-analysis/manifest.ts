import { ChartNoAxesCombined } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const dataAnalysisId = 'official-data-analysis';

export default {
  id: dataAnalysisId,
  name: '企业数据分析数字员工',
  description: '从本地数据定义指标，查看异常分组和来源明细',
  category: '运营',
  icon: ChartNoAxesCombined,
  accent: '#4d4f92',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 730 },
  minSize: { w: 345, h: 450 },
  singleton: true,
} satisfies AppDefinition;
