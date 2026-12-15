import {
  apps,
  getApp,
  isKnownApp,
  isOfficialAppId,
  officialAppGrant,
  personalSystemApps,
} from './appRegistry';
import { useDesktopStore, type PersonalAppLaunch } from './desktopStore';
import { useSessionStore } from '../session/sessionStore';
import { ApiError, api, type ApiApp } from '../api/client';
import { isPersonalShortcut, type ShortcutId } from './types';

export function useInstalledDesktopApps() {
  const catalog = useSessionStore((state) => state.apps);
  const installed = new Set(
    catalog
      .filter(
        (app) => app.installed && (!isOfficialAppId(app.id) || app.distribution === 'builtin'),
      )
      .map((app) => app.id),
  );
  const businessApps = apps.filter(
    (app) => installed.has(app.id) || (app.alwaysInstalled && !isOfficialAppId(app.id)),
  );
  const ids = new Set(businessApps.map(({ id }) => id));
  return [...businessApps, ...personalSystemApps.filter(({ id }) => !ids.has(id))];
}

export async function openPersonalAppReceipt(target: PersonalAppLaunch) {
  if (target.preview) {
    useDesktopStore.getState().openPersonalAppFromCatalog(target);
    return;
  }
  await launchReleasedPersonalApp(target.appId, target);
}

async function launchReleasedPersonalApp(appId: string, receipt?: PersonalAppLaunch) {
  const { token, user } = useSessionStore.getState();
  if (!token || !user) return;
  const sourceWindow = useDesktopStore.getState().activeId;
  const sameSession = () => {
    const current = useSessionStore.getState();
    return (
      current.token === token && current.user?.id === user.id && current.user.orgId === user.orgId
    );
  };
  try {
    // Resolve at click time so even an old icon targets the current release.
    const release = await api.personalAppRelease(token, user.orgId, appId);
    const version = await api.personalAppVersion(token, user.orgId, appId, release.versionId);
    if (!sameSession() || document.hidden || useDesktopStore.getState().activeId !== sourceWindow)
      return;
    if (
      release.appId !== appId ||
      version.appId !== appId ||
      version.id !== release.versionId ||
      (receipt &&
        (receipt.versionId !== release.versionId ||
          receipt.versionNumber !== version.versionNumber))
    ) {
      useDesktopStore
        .getState()
        .pushNotification('个人应用', '应用正式版已变更，请从桌面打开当前版本。');
      return;
    }
    const definition = version.definition;
    if (
      !definition ||
      typeof definition !== 'object' ||
      !('title' in definition) ||
      typeof definition.title !== 'string'
    ) {
      throw new Error('Invalid personal application definition');
    }
    const target = { appId, versionId: release.versionId, preview: false };
    const desktop = useDesktopStore.getState();
    if ('kind' in definition && definition.kind === 'linux-web-program') {
      desktop.openApp('personal-program', { ...target, name: definition.title });
    } else {
      desktop.openPersonalAppFromCatalog({
        ...target,
        title: definition.title,
        versionNumber: version.versionNumber,
      });
    }
  } catch {
    if (sameSession())
      useDesktopStore.getState().pushNotification('个人应用', '无法打开此应用的正式版，请重试。');
  }
}

export async function launchApp(appId: ShortcutId): Promise<void> {
  if (isPersonalShortcut(appId)) {
    await launchReleasedPersonalApp(appId.slice('personal-app:'.length));
    return;
  }
  if (!isKnownApp(appId)) {
    return;
  }
  const session = useSessionStore.getState();
  const entry = session.apps.find((app) => app.id === appId);
  const official = isOfficialAppId(appId);
  if (official && entry?.distribution !== 'builtin') {
    return;
  }
  const definition = getApp(appId);
  if (definition.alwaysInstalled && !official) {
    useDesktopStore.getState().openApp(appId);
    return;
  }

  const paid = Boolean(entry && entry.priceCents > 0);

  // 核心最小化：未安装应用不在本地静默安装，统一引导到应用市场详情。
  if (entry && !entry.installed) {
    useDesktopStore
      .getState()
      .pushNotification('应用市场', `${entry.name} 尚未安装，请在应用市场中下载。`);
    useDesktopStore.getState().openAppStoreDetail(appId);
    return;
  }

  if (
    entry &&
    paid &&
    (official
      ? !officialAppGrant(entry)
      : entry.subscriptionStatus !== 'active' && entry.subscriptionStatus !== 'trialing')
  ) {
    useDesktopStore
      .getState()
      .pushNotification('应用市场', `${entry.name} 订阅已到期，请在应用市场中续订。`);
    useDesktopStore.getState().openAppStoreDetail(appId);
    return;
  }

  useDesktopStore.getState().openApp(appId);
}

function remoteLaunchMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402) return '订阅未生效，请在应用市场续订后再打开。';
    if (error.status === 409) return '应用未安装或不是远程应用，请先安装最新版本。';
    if (error.status === 404) return '应用不可用，请刷新应用市场后重试。';
  }
  return '远程应用打开失败，请稍后重试。';
}

export async function launchRemoteApp(app: ApiApp): Promise<void> {
  const desktop = useDesktopStore.getState();
  if (!app.installed) {
    desktop.pushNotification('应用市场', `${app.name} 尚未安装，请在应用市场中下载。`);
    desktop.openApp('app-store');
    return;
  }
  if (
    app.priceCents > 0 &&
    app.subscriptionStatus !== 'active' &&
    app.subscriptionStatus !== 'trialing'
  ) {
    desktop.pushNotification('应用市场', `${app.name} 订阅已到期，请在应用市场中续订。`);
    desktop.openApp('app-store');
    return;
  }

  const session = useSessionStore.getState();
  if (!session.token || !session.user) {
    desktop.pushNotification('登录已过期', '请重新登录后再打开应用。');
    return;
  }

  try {
    const created = await api.createAppSession(session.token, session.user.orgId, app.id);
    useDesktopStore.getState().openRemoteApp({
      appId: created.appId,
      name: created.title || app.name,
      entryUrl: created.entryUrl,
      origin: created.origin,
      permissions: created.permissions,
    });
  } catch (error) {
    const current = useDesktopStore.getState();
    current.pushNotification('远程应用', remoteLaunchMessage(error));
    if (
      error instanceof ApiError &&
      (error.status === 402 || error.status === 404 || error.status === 409)
    ) {
      current.openApp('app-store');
    }
  }
}
