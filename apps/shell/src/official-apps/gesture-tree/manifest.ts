import { lazy } from 'react';
import { TreePine } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const gestureTreeAppId = 'official-gesture-tree';

export default {
  id: gestureTreeAppId,
  name: '手势交互圣诞树',
  description: '用手势或键盘装饰原创圣诞树，保存布局并导出 SVG',
  category: '休闲',
  tier: 'demo',
  icon: TreePine,
  accent: '#1f6b4f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 840 },
  minSize: { w: 320, h: 480 },
  singleton: true,
} satisfies AppDefinition;
