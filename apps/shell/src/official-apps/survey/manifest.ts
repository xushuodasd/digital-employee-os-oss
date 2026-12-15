import { lazy } from 'react';
import { ListChecks } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const surveyAppId = 'official-survey';

export default {
  id: surveyAppId,
  name: 'AI 问卷',
  description: '设计文本、单选、多选和评分题，试填答卷并查看分布、导出 CSV',
  category: '表单',
  icon: ListChecks,
  accent: '#a14b2c',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1100, h: 740 },
  minSize: { w: 320, h: 420 },
  singleton: true,
} satisfies AppDefinition;
