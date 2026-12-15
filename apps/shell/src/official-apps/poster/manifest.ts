import { lazy } from 'react';
import { Palette } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const posterAppId = 'official-poster';

export default {
  id: posterAppId,
  name: 'AI 海报设计',
  description: '选择场景模板，编辑文案与配色，导出本地 PNG 海报',
  category: '设计',
  icon: Palette,
  accent: '#b4452b',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 320 },
  singleton: true,
} satisfies AppDefinition;
