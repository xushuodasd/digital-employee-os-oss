import { lazy } from 'react';
import { ListChecks } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const sopId = 'official-sop';

export default {
  id: sopId,
  name: 'SOP 规范过滤器',
  description: '用同一组标准对照多份规范，检查出处并导出修订清单',
  category: '办公',
  icon: ListChecks,
  accent: '#925039',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1110, h: 730 },
  minSize: { w: 320, h: 370 },
  singleton: true,
} satisfies AppDefinition;
