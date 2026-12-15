import { lazy } from 'react';
import { Music } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const musicAppId = 'official-music';

export default {
  id: musicAppId,
  name: 'AI 音乐生成',
  description: '按用途、情绪和编制生成原创音乐选项，试听对比并导出 WAV',
  category: '媒体',
  icon: Music,
  accent: '#b6421f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 760 },
  minSize: { w: 320, h: 360 },
  singleton: true,
} satisfies AppDefinition;
