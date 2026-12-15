import { lazy } from 'react';
import { Mic } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const meetingAppId = 'official-meeting';

export default {
  id: meetingAppId,
  name: 'AI 会议纪要',
  description: '转写会议录音或导入文字稿，核对议题、决定与行动项并导出分享稿',
  category: '办公',
  icon: Mic,
  accent: '#1f6f64',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 740 },
  minSize: { w: 330, h: 420 },
  singleton: true,
} satisfies AppDefinition;
