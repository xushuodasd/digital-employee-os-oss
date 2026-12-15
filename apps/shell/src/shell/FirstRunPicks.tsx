import type { ApiApp } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { getApp, isKnownApp, officialAppGrant } from './appRegistry';
import { useDesktopStore } from './desktopStore';
import { launchApp } from './launcher';
import type { OfficialAppId } from './types';

type FirstRunPick = {
  appId: OfficialAppId;
  label: string;
  purpose: string;
};

// 使用当前已注册的官方应用入口，避免推荐目录里不存在的应用。
const FIRST_RUN_PICKS: readonly FirstRunPick[] = [
  {
    appId: 'official-meeting',
    label: '会议纪要',
    purpose: '录音转写，整理决定与行动项',
  },
  {
    appId: 'official-policy-intelligence',
    label: '政策简报',
    purpose: '订阅政策主题，查看每日简报',
  },
  {
    appId: 'official-quote',
    label: '方案报价',
    purpose: '整理服务范围，导出报价单',
  },
];

const MANAGE_ROLES = new Set(['owner', 'admin', 'sysadmin']);

type PickView = {
  pick: FirstRunPick;
  entry: ApiApp;
  authorized: boolean;
  action: string;
};

function actionFor(entry: ApiApp, authorized: boolean, canManage: boolean): string {
  if (authorized) return '打开';
  if (entry.installed) return '查看详情';
  return canManage ? '去安装' : '查看详情';
}

function hintFor(entry: ApiApp, authorized: boolean, canManage: boolean): string {
  if (authorized) return '已开通，直接打开';
  if (entry.installed) return canManage ? '订阅需处理，查看详情' : '订阅需管理员处理';
  return canManage ? '尚未安装，进入应用详情' : '尚未安装，安装需管理员';
}

export function FirstRunPicks() {
  const user = useSessionStore((state) => state.user);
  const catalog = useSessionStore((state) => state.apps);
  const appsLoading = useSessionStore((state) => state.appsLoading);
  const appsError = useSessionStore((state) => state.appsError);
  const dismissed = useDesktopStore((state) => state.firstRunDismissed);
  const dismissFirstRun = useDesktopStore((state) => state.dismissFirstRun);
  const openAppStoreDetail = useDesktopStore((state) => state.openAppStoreDetail);

  // 目录尚未就绪时不展示，避免把真实的已安装状态误判为未安装。
  if (!user || dismissed || appsLoading || appsError) {
    return null;
  }

  const picks: PickView[] = [];
  const canManage = user.roles.some((role) => MANAGE_ROLES.has(role));
  for (const pick of FIRST_RUN_PICKS) {
    const entry = catalog.find((app) => app.id === pick.appId);
    if (!entry || !isKnownApp(entry.id)) continue;
    const authorized = Boolean(officialAppGrant(entry));
    picks.push({
      pick,
      entry,
      authorized,
      action: actionFor(entry, authorized, canManage),
    });
  }

  if (picks.length === 0) {
    return null;
  }

  const choose = (view: PickView) => {
    dismissFirstRun();
    if (view.authorized) {
      void launchApp(view.pick.appId);
      return;
    }
    // 未安装或订阅未生效时只定位到真实目录详情；安装与计费仍由应用市场处理。
    openAppStoreDetail(view.pick.appId);
  };

  return (
    <section className="quick-start" aria-label="首次使用推荐">
      <span className="quick-start-label">开始</span>
      <div className="quick-start-links">
        {picks.map((view) => {
          const definition = getApp(view.pick.appId);
          const Icon = definition.icon;
          const hint = hintFor(view.entry, view.authorized, canManage);
          return (
            <button
              key={view.pick.appId}
              type="button"
              className="quick-start-link"
              aria-label={`${view.pick.label}：${view.action}（${hint}）`}
              title={view.pick.purpose}
              onClick={() => choose(view)}
            >
              <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
              <span>{view.pick.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
