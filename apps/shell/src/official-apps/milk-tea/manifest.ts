import { Bubbles } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const milkTeaId = 'official-milk-tea';

export default {
  id: milkTeaId,
  name: '奶茶选择器',
  description: '按预算比较饮品，再调整糖度、冰量和加料，收藏自己的配方',
  category: '生活',
  tier: 'demo',
  icon: Bubbles,
  accent: '#a74831',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1040, h: 720 },
  minSize: { w: 320, h: 390 },
  singleton: true,
} satisfies AppDefinition;
