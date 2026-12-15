import { Truck } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const orderTrackerId = 'official-order-tracker';

export default {
  id: orderTrackerId,
  name: '订单追踪助手',
  description: '核对订单与物流轨迹，安排异常跟进',
  category: '运营',
  icon: Truck,
  accent: '#194e69',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1100, h: 690 },
  minSize: { w: 340, h: 460 },
  singleton: true,
} satisfies AppDefinition;
