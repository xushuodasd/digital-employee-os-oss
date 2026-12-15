import { lazy } from 'react';
import { BookOpen } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const researchWritingAppId = 'official-research-writing';

export default {
  id: researchWritingAppId,
  name: '一站式论文写作平台',
  description: '从定题、提纲到正文、文献引用与版本快照，导出带参考文献的论文',
  category: '写作',
  icon: BookOpen,
  accent: '#8a3f2b',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1240, h: 800 },
  minSize: { w: 360, h: 360 },
  singleton: true,
} satisfies AppDefinition;
