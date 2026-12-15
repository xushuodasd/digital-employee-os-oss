import { lazy } from 'react';
import { Mic } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const spokenEnglishId = 'official-spoken-english';

export default {
  id: spokenEnglishId,
  name: '天天口语',
  description: '按主题开口练习英语，回听录音并记录语速、音量与自评',
  category: '语言',
  icon: Mic,
  accent: '#0f665d',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 360 },
  singleton: true,
} satisfies AppDefinition;
