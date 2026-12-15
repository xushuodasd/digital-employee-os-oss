import { lazy } from 'react';
import { Table2 } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const tableAppId = 'official-multidimensional-table';

export default {
  id: tableAppId,
  name: 'AI 多维表格',
  description: '用带类型的字段和记录搭建多维表格，切换筛选与分组视图并导出 CSV',
  category: '经营',
  icon: Table2,
  accent: '#9a5b13',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 740 },
  minSize: { w: 320, h: 380 },
  singleton: true,
} satisfies AppDefinition;
