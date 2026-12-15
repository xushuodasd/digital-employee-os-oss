import { lazy } from 'react';
import { Cat } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const petAppId = 'official-desktop-pet';

export default {
  id: petAppId,
  name: '桌宠模拟器',
  description: '导入本地图片，养成会动的桌面宠物，并开启可拖动的悬浮互动',
  category: '休闲',
  tier: 'demo',
  icon: Cat,
  accent: '#b4552f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1040, h: 720 },
  minSize: { w: 360, h: 380 },
  singleton: true,
} satisfies AppDefinition;
