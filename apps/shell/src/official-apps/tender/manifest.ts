import { lazy } from 'react';
import { Gavel } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const tenderAppId = 'official-tender';

export default {
  id: tenderAppId,
  name: '招标助手',
  description: '导入招标原文，整理资格与评分条款，形成带出处、证据和责任的响应清单',
  category: '采购',
  icon: Gavel,
  accent: '#8a4d21',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1130, h: 750 },
  minSize: { w: 320, h: 360 },
  singleton: true,
} satisfies AppDefinition;
