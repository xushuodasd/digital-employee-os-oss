import { Radar } from 'lucide-react';
import { lazy } from 'react';

export default {
  id: 'official-policy-intelligence' as const,
  name: '政策、情报员工',
  description: '订阅政策主题，查阅每日简报与原文出处',
  category: 'AI',
  icon: Radar,
  accent: 'linear-gradient(145deg, #164740, #368778)',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1020, h: 720 },
  minSize: { w: 328, h: 330 },
  singleton: true,
};
