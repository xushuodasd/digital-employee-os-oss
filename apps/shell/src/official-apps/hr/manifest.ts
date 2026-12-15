import { lazy } from 'react';
import { Users } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const hrAppId = 'official-hr';

export default {
  id: hrAppId,
  name: '人事管理系统',
  description: '维护员工、招聘、工位、考勤、工卡与行政出差申请并导出记录',
  category: '人事',
  icon: Users,
  accent: '#2f6b57',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 340 },
  singleton: true,
} satisfies AppDefinition;
