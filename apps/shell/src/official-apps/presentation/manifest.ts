import { Presentation } from 'lucide-react';
import { lazy } from 'react';

export default {
  id: 'official-presentation' as const,
  name: 'PPT 生成器',
  description: '由汇报材料生成可编辑的页面，并导出 PowerPoint 文稿',
  category: '办公',
  icon: Presentation,
  accent: '#6446d3',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1130, h: 740 },
  minSize: { w: 320, h: 330 },
  singleton: true,
};
