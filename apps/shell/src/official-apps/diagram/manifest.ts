import { lazy } from 'react';
import { Network } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const diagramAppId = 'official-diagram';

export default {
  id: diagramAppId,
  name: '架构流程图生成器',
  description: '从流程描述生成可编辑的节点连线图，并导出 SVG 图稿',
  category: '团队协作',
  icon: Network,
  accent: '#b45309',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 740 },
  minSize: { w: 340, h: 360 },
  singleton: true,
} satisfies AppDefinition;
