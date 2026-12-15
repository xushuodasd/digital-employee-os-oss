import { lazy } from 'react';
import { LibraryBig } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const enterpriseQaId = 'official-enterprise-qa';

export default {
  id: enterpriseQaId,
  name: '企业知识问答助手',
  description: '在企业制度中查找有原文出处的答复、适用条件和咨询渠道',
  category: 'AI',
  icon: LibraryBig,
  accent: '#146353',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1020, h: 720 },
  minSize: { w: 320, h: 355 },
  singleton: true,
} satisfies AppDefinition;
