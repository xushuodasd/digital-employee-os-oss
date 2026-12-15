import { lazy } from 'react';
import { ClipboardList } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const handoffId = 'official-handoff';

export default {
  id: handoffId,
  name: '工作交接助手',
  description: '比对项目记录、复核决定与待办并导出交接包',
  category: '协作',
  icon: ClipboardList,
  accent: '#254a87',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1070, h: 730 },
  minSize: { w: 325, h: 360 },
  singleton: true,
} satisfies AppDefinition;
