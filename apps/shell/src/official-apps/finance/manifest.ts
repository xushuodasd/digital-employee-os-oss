import { ReceiptCent } from 'lucide-react';
import { lazy } from 'react';
import type { AppDefinition } from '../../shell/appRegistry';

export const financeId = 'official-finance';

export default {
  id: financeId,
  name: '财务 AI 数字员工',
  description: '用应收与回款明细核对分笔、差额及人工复核',
  category: '运营',
  icon: ReceiptCent,
  accent: '#74393a',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1130, h: 740 },
  minSize: { w: 340, h: 450 },
  singleton: true,
} satisfies AppDefinition;
