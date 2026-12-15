import { lazy } from 'react';
import { Clapperboard } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const videoEditorId = 'official-video-editor';

export default {
  id: videoEditorId,
  name: '视频剪辑',
  description: '导入本地视频，截取片段并排入时间线，预览后导出短片',
  category: '媒体',
  icon: Clapperboard,
  accent: '#ff8a5c',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 760 },
  minSize: { w: 320, h: 430 },
  singleton: true,
} satisfies AppDefinition;
