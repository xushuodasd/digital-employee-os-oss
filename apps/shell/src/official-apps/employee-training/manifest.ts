import { lazy } from 'react';
import { GraduationCap } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const employeeTrainingAppId = 'official-employee-training';

export default {
  id: employeeTrainingAppId,
  name: '数字员工训练场',
  description: '建立带期望的训练场景，用本地合成夹具回放并复核工具调用与输出',
  category: '数字员工',
  icon: GraduationCap,
  accent: '#1f7a5c',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 780 },
  minSize: { w: 330, h: 340 },
  singleton: true,
} satisfies AppDefinition;
