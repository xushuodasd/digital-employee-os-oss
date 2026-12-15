import { Sprout } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const matchThreeAppId = 'official-match-three';

export default {
  id: matchThreeAppId,
  name: '豌豆消消乐',
  description: '交换相邻豌豆连成三颗，在限定步数内达成目标并保存最高分',
  category: '游戏',
  tier: 'demo',
  icon: Sprout,
  accent: '#4f7d2a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1000, h: 780 },
  minSize: { w: 320, h: 420 },
  singleton: true,
} satisfies AppDefinition;
