import { AudioLines } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const accompanimentId = 'official-accompaniment';

export default {
  id: accompanimentId,
  name: '赛博伴奏器',
  description: '设置速度、拍号、调性和节奏，练习时播放循环伴奏',
  category: '音乐',
  icon: AudioLines,
  accent: '#a9cf5a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 950, h: 675 },
  minSize: { w: 320, h: 420 },
  singleton: true,
} satisfies AppDefinition;
