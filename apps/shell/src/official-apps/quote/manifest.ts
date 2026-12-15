import { lazy } from 'react';
import { ReceiptText } from 'lucide-react';
import type { AppDefinition } from '../../shell/appRegistry';

export const quoteAppId = 'official-quote';

export default {
  id: quoteAppId,
  name: '方案报价生成器',
  description: '整理服务范围与明细，核对人民币金额并导出报价单',
  category: '销售',
  icon: ReceiptText,
  accent: '#284c86',
  component: lazy(() => import('./App')),
  defaultSize: { w: 1090, h: 730 },
  minSize: { w: 320, h: 320 },
  singleton: true,
} satisfies AppDefinition;
