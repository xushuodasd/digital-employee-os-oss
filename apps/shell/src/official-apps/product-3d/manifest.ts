import { Boxes } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const product3dAppId = 'official-product-3d';

export default {
  id: product3dAppId,
  name: '3D 产品动画',
  description: '导入 OBJ 模型，调爆炸视图与镜头，编排关键帧并导出静帧或动画',
  category: '设计',
  icon: Boxes,
  accent: '#e6a45a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 760 },
  minSize: { w: 320, h: 340 },
  singleton: true,
} satisfies AppDefinition;
