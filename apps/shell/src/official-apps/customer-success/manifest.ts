import { lazy } from 'react';
import { HeartHandshake } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const customerSuccessAppId = 'official-customer-success';

export default {
  id: customerSuccessAppId,
  name: '增值服务员工',
  description: '核对增值服务的适用层级与条件，形成带出处和跟进路径的办理建议',
  category: '客户服务',
  icon: HeartHandshake,
  accent: '#8a4b2f',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1120, h: 740 },
  minSize: { w: 320, h: 400 },
  singleton: true,
} satisfies AppDefinition;
