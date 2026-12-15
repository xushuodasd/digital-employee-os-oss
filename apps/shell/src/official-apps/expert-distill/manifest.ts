import { lazy } from 'react';
import { FlaskConical } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const expertDistillId = 'official-expert-distill';

export default {
  id: expertDistillId,
  name: '专家经验蒸馏器',
  description: '从访谈追问中提炼判断依据、例外与边界，导出有原文证据的经验手册',
  category: '数字员工',
  icon: FlaskConical,
  accent: '#8a4b1e',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1240, h: 760 },
  minSize: { w: 330, h: 360 },
  singleton: true,
} satisfies AppDefinition;
