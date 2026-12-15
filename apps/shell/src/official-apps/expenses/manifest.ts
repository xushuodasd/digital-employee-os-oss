import { lazy } from 'react';
import { ReceiptText } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const expensesAppId = 'official-expenses';

export default {
  id: expensesAppId,
  name: '发票报销工具',
  description: '导入本地票据、查重分组，记录本地审批与报销状态',
  category: '内部工具',
  icon: ReceiptText,
  accent: '#10594a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1180, h: 780 },
  minSize: { w: 320, h: 360 },
  singleton: true,
} satisfies AppDefinition;
