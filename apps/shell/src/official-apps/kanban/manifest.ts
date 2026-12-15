import { lazy } from 'react';
import { Columns3 } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const kanbanAppId = 'official-kanban';

export default {
  id: kanbanAppId,
  name: '项目任务看板',
  description: '建立项目任务，安排负责人与期限，跟踪依赖、阻塞和延期',
  category: '团队协作',
  icon: Columns3,
  accent: '#1f6657',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 740 },
  minSize: { w: 320, h: 360 },
  singleton: true,
} satisfies AppDefinition;
