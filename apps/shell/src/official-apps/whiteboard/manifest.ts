import { lazy } from 'react';
import { PenTool } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const whiteboardAppId = 'official-whiteboard';

export default {
  id: whiteboardAppId,
  name: '共享白板',
  description: '按协作房间共同绘制、整理便签与连线，保存并导出 SVG',
  category: '团队协作',
  icon: PenTool,
  accent: '#a9532f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 760 },
  minSize: { w: 320, h: 320 },
  singleton: true,
} satisfies AppDefinition;
