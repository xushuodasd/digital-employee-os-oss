import { lazy } from 'react';
import { PenLine } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const contentId = 'official-content';

export default {
  id: contentId,
  name: '内容员工',
  description: '从品牌资料整理三渠道稿件与配图方案，归档版本并导出成品',
  category: '营销',
  icon: PenLine,
  accent: '#b4452f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 380 },
  singleton: true,
} satisfies AppDefinition;
