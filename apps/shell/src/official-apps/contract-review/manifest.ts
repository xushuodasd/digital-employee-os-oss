import { lazy } from 'react';
import { Scale } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const contractReviewAppId = 'official-contract-review';

export default {
  id: contractReviewAppId,
  name: '法务与合同审阅助手',
  description: '对照两个文本版本的条款差异，记录审阅人标注与处理动作并导出审阅清单',
  category: '审阅',
  icon: Scale,
  accent: '#7c2f39',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 780 },
  minSize: { w: 340, h: 320 },
  singleton: true,
} satisfies AppDefinition;
