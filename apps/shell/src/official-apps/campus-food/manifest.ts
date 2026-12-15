import { Utensils } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const campusFoodId = 'official-campus-food';

export default {
  id: campusFoodId,
  name: '北理工园区吃什么',
  description: '按园区、餐别、口味和预算，从自己的菜单里选一餐',
  category: '生活',
  tier: 'demo',
  icon: Utensils,
  accent: '#3a563d',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1000, h: 700 },
  minSize: { w: 320, h: 370 },
  singleton: true,
} satisfies AppDefinition;
