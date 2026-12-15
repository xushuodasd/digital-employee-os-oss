import { lazy } from 'react';
import { FilePenLine } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const governmentWritingId = 'official-government-writing';

export default {
  id: governmentWritingId,
  name: 'AI 公文协作助手',
  description: '按通知、请示或纪要整理来源材料，核稿修订并导出可打印清稿',
  category: '办公',
  icon: FilePenLine,
  accent: '#8f2b2b',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 380 },
  singleton: true,
} satisfies AppDefinition;
