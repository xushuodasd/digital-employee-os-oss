import { Moon } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const sleepAppId = 'official-sleep';

export default {
  id: sleepAppId,
  name: '睡眠监测器',
  description: '导入本地睡眠记录或模拟数据，查看睡眠时间线与趋势统计',
  category: '休闲',
  tier: 'demo',
  icon: Moon,
  accent: '#d0a45a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1100, h: 760 },
  minSize: { w: 320, h: 420 },
  singleton: true,
} satisfies AppDefinition;
