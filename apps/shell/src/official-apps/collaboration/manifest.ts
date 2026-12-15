import { MessagesSquare } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export default {
  id: 'official-collaboration',
  name: '人机协作室',
  description: '邀请成员讨论任务并共享数字员工产物',
  category: '协作',
  icon: MessagesSquare,
  accent: '#293c68',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 720 },
  minSize: { w: 330, h: 360 },
  singleton: true,
} satisfies AppDefinition;
