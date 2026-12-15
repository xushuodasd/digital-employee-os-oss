import { lazy } from 'react';
import { Crown } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const threeKingdomsAppId = 'official-three-kingdoms';

export default {
  id: threeKingdomsAppId,
  name: '重生之我在三国当皇帝',
  description: '选择汉末身份，在限时事件中决断施政，经营资源与改革，保存本纪直至中兴或败亡',
  category: '游戏',
  tier: 'demo',
  icon: Crown,
  accent: '#9c2b22',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1160, h: 790 },
  minSize: { w: 340, h: 420 },
  singleton: true,
} satisfies AppDefinition;
