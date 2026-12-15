import { Clapperboard } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const videoGenerationAppId = 'official-video-generation';

export default {
  id: videoGenerationAppId,
  name: 'AI 视频生成',
  description: '导入并裁剪素材，编排分镜、字幕与旁白，本地导出成片或调用企业视频模型生成 MP4',
  category: '媒体',
  icon: Clapperboard,
  accent: '#e5b567',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 780 },
  minSize: { w: 320, h: 340 },
  singleton: true,
} satisfies AppDefinition;
