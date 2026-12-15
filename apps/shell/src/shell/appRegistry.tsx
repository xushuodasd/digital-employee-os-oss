import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import {
  Bot,
  Folder,
  Globe,
  LayoutGrid,
  Orbit,
  Presentation,
  Package,
  Settings,
  Store,
  Terminal,
} from 'lucide-react';
import type { ApiApp } from '../api/client';
import { officialApps } from './officialApps';
import type {
  AppId,
  OfficialAppId,
  PersonalProgramWindow,
  RemoteAppWindow,
  SystemWorkspaceId,
} from './types';

export type AppDefinition = {
  id: AppId;
  name: string;
  description: string;
  category: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
  accent: string;
  component: LazyExoticComponent<
    ComponentType<{
      personalProgram?: PersonalProgramWindow;
      remote?: RemoteAppWindow;
      active?: boolean;
    }>
  >;
  defaultSize: { w: number; h: number };
  minSize: { w: number; h: number };
  singleton: boolean;
  /** Demo/experience apps showcase the OS; they are not enterprise workflow surface. */
  tier?: 'demo';
  /** System apps that are always present regardless of tenant catalog state. */
  alwaysInstalled?: boolean;
};

export const apps: AppDefinition[] = [
  {
    id: 'app-store',
    name: '应用市场',
    description: '发现、试用、安装企业应用',
    category: '平台',
    icon: Store,
    alwaysInstalled: true,
    accent: 'linear-gradient(145deg, #007aff, #64d2ff)',
    component: lazy(() => import('../apps/AppStoreApp')),
    defaultSize: { w: 1180, h: 760 },
    minSize: { w: 480, h: 420 },
    singleton: true,
  },
  ...officialApps,
];

// Product keeps these as demos; the frozen registry test stops the demo
// surface from growing silently.
export const demoAppIds: ReadonlySet<string> = new Set(
  apps.filter((app) => app.tier === 'demo').map((app) => app.id),
);

export function isDemoApp(id: string): boolean {
  return demoAppIds.has(id);
}

const systemApps: AppDefinition[] = [
  {
    id: 'system-files',
    name: '文件',
    description: '浏览工作区文件和任务产物',
    category: '系统',
    icon: Folder,
    accent: '#f4c480',
    component: lazy(() => import('./SystemFiles')),
    defaultSize: { w: 720, h: 480 },
    minSize: { w: 300, h: 270 },
    singleton: true,
  },
  {
    id: 'system-settings',
    name: '系统设置',
    description: '七曜 OS 桌面与 Linux 容器',
    category: '系统',
    icon: Settings,
    accent: '#a4cfda',
    component: lazy(() => import('./SystemSettings')),
    defaultSize: { w: 1000, h: 700 },
    minSize: { w: 380, h: 340 },
    singleton: true,
  },
  {
    id: 'system-web',
    name: '网页',
    description: '读取公开网页正文、链接和表格',
    category: '系统',
    icon: Globe,
    accent: '#8fb7ff',
    component: lazy(() => import('./SystemWeb')),
    defaultSize: { w: 900, h: 640 },
    minSize: { w: 360, h: 300 },
    singleton: true,
  },
  {
    id: 'system-employees',
    name: '数字员工',
    description: '创建数字员工、安排班次并查看运行',
    category: '系统',
    icon: Bot,
    accent: '#8fd0c2',
    component: lazy(() => import('../employees/EmployeeApp')),
    defaultSize: { w: 1040, h: 720 },
    minSize: { w: 420, h: 360 },
    singleton: true,
  },
];

export const personalSystemApps: AppDefinition[] = [
  ...systemApps,
  {
    id: 'system-terminal',
    name: '终端',
    description: '打开个人 Linux 工作区的命令行',
    category: '系统',
    icon: Terminal,
    accent: '#9ad5b8',
    component: lazy(() => import('./SystemTerminal')),
    defaultSize: { w: 740, h: 430 },
    minSize: { w: 288, h: 220 },
    singleton: true,
  },
  {
    id: 'system-xunxing',
    name: '七曜巡星',
    description: '在对话中使用个人工作区的文件、应用和计划',
    category: '系统',
    icon: Orbit,
    accent: '#9d8cf0',
    component: lazy(() => import('./XunxingAgent')),
    defaultSize: { w: 900, h: 640 },
    minSize: { w: 340, h: 300 },
    singleton: true,
  },
  {
    id: 'system-xunxing-demo',
    name: '巡星演示',
    description: '体验智能简报、数据分析和应用生成',
    category: '系统',
    icon: Presentation,
    accent: '#7355ce',
    component: lazy(() => import('../xunxing-demo/XunxingDemo')),
    defaultSize: { w: 980, h: 700 },
    minSize: { w: 330, h: 320 },
    singleton: true,
  },
  {
    id: 'system-personal-apps',
    name: '我的应用',
    description: '预览和打开巡星为你制作的应用',
    category: '系统',
    icon: LayoutGrid,
    accent: '#a4cfda',
    component: lazy(() => import('../personal-apps/PersonalAppsHost')),
    defaultSize: { w: 860, h: 620 },
    minSize: { w: 340, h: 300 },
    singleton: true,
  },
];

export function systemAppsForWorkspace(workspace: SystemWorkspaceId): AppDefinition[] {
  return workspace === 'personal' ? personalSystemApps : systemApps;
}

// 宿主窗口由各自的应用入口创建，不出现在启动台、快捷方式或命令面板中。
export const hiddenApps: AppDefinition[] = [
  {
    id: 'personal-program',
    name: '个人程序',
    description: '打开独立的 Linux Web 程序',
    category: '系统',
    icon: LayoutGrid,
    accent: '#a4cfda',
    component: lazy(() => import('../personal-apps/PersonalProgramHost')),
    defaultSize: { w: 940, h: 660 },
    minSize: { w: 320, h: 280 },
    singleton: false,
  },
  {
    id: 'remote-app',
    name: '远程应用',
    description: '在隔离沙箱中运行的第三方远程应用',
    category: '平台',
    icon: Package,
    accent: 'linear-gradient(145deg, #5e5ce6, #64d2ff)',
    component: lazy(() => import('./RemoteAppHost')),
    defaultSize: { w: 1000, h: 700 },
    minSize: { w: 480, h: 360 },
    singleton: false,
  },
];

const appMap = new Map<AppId, AppDefinition>(
  [...apps, ...personalSystemApps, ...hiddenApps].map((app) => [app.id, app]),
);

export const knownAppIds: ReadonlySet<string> = new Set<AppId>(appMap.keys());

export function isKnownApp(id: string): id is AppId {
  return appMap.has(id as AppId);
}

export function isOfficialAppId(id: string): id is OfficialAppId {
  return id.startsWith('official-') && isKnownApp(id);
}

export function isOfficialBuiltinApp(
  app: ApiApp,
): app is ApiApp & { id: OfficialAppId; distribution: 'builtin' } {
  return app.distribution === 'builtin' && isOfficialAppId(app.id);
}

export function officialAppGrant(app: ApiApp) {
  if (!isOfficialBuiltinApp(app) || !app.installed) return;
  if (app.priceCents <= 0) return { id: app.id, expiresAt: Infinity };
  if (app.subscriptionStatus !== 'active' && app.subscriptionStatus !== 'trialing') return;

  const expiresAt = Date.parse(app.currentPeriodEnd ?? '');
  if (expiresAt > Date.now()) return { id: app.id, expiresAt };
}

export function getApp(id: AppId): AppDefinition {
  const app = appMap.get(id);
  if (!app) {
    throw new Error(`unknown app: ${id}`);
  }
  return app;
}
