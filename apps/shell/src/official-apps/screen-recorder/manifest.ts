import { Monitor } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const screenRecorderAppId = 'official-screen-recorder';

export default {
  id: screenRecorderAppId,
  name: '画板录屏',
  description: '共享屏幕或窗口，录制并预览、下载 WebM/MP4 录像',
  category: '媒体',
  icon: Monitor,
  accent: '#e2485a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1080, h: 720 },
  minSize: { w: 340, h: 430 },
  singleton: true,
} satisfies AppDefinition;
