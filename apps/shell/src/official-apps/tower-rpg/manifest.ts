import { lazy } from 'react';
import { Castle } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const towerAppId = 'official-tower-rpg';

export default {
  id: towerAppId,
  name: '魔塔题材游戏',
  description: '在原创六层魔塔中管理生命、钥匙与药水，推演路线并回合制登顶',
  category: '游戏',
  tier: 'demo',
  icon: Castle,
  accent: '#d39a55',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 420 },
  singleton: true,
} satisfies AppDefinition;
