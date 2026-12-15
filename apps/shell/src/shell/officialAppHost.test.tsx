import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  ApiError,
  type ApiApp,
  type ApiAppDetail,
  type ApiInstall,
  type ApiUser,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { apps, getApp, isKnownApp } from './appRegistry';
import { Desktop } from './Desktop';
import { switchDesktopWorkspace, useDesktopStore } from './desktopStore';
import { launchApp } from './launcher';

vi.mock('./officialApps', async () => {
  const { lazy } = await import('react');
  const { Package } = await import('lucide-react');
  return {
    officialApps: [
      {
        id: 'official-host-fixture',
        name: '官方应用测试',
        description: '应用宿主测试',
        category: 'AI',
        icon: Package,
        accent: '#a4cfda',
        component: lazy(async () => ({ default: () => <p>官方窗口内容</p> })),
        defaultSize: { w: 600, h: 480 },
        minSize: { w: 340, h: 300 },
        singleton: true,
      },
    ],
  };
});

const appId = 'official-host-fixture';
const app: ApiApp = {
  id: appId,
  name: '官方应用测试',
  entry: `apps/${appId}`,
  version: '1.0.0',
  type: 'native',
  category: 'ai',
  permissions: [],
  distribution: 'builtin',
  installed: true,
  installedVersion: '1.0.0',
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};
const user: ApiUser = {
  id: 'host-user',
  orgId: 'host-org',
  email: 'member@example.test',
  displayName: 'Member',
  roles: ['member'],
};

const installResponse: ApiInstall = {
  id: 'test-install',
  appId,
  version: app.version,
  status: 'installed',
  grantedScopes: [],
  plan: 'free',
  subscriptionStatus: 'none',
  installedAt: '2026-12-04T00:00:00Z',
};

function paidApp(subscriptionStatus = 'active'): ApiApp {
  return {
    ...app,
    plan: 'paid',
    priceCents: 100,
    subscriptionStatus,
    currentPeriodEnd: new Date(Date.now() + 1_000).toISOString(),
  };
}

async function signIn(account = user) {
  vi.spyOn(api, 'login').mockResolvedValueOnce({
    token: `test-${account.orgId}`,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: account,
  });
  await useSessionStore.getState().signIn(account.email, 'test password');
}

async function loadCatalog(items: ApiApp[]) {
  vi.spyOn(api, 'apps').mockResolvedValueOnce({ items });
  await useSessionStore.getState().loadApps();
}

function savedWindowIds() {
  return useDesktopStore.getState().windows.map((window) => window.id);
}

beforeEach(async () => {
  window.localStorage.clear();
  await signIn();
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().signOut('test reset');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('official app hosting', () => {
  it('recognizes registered official apps without trusting the ID prefix alone', () => {
    expect(isKnownApp(appId)).toBe(true);
    expect(isKnownApp('official-without-a-manifest')).toBe(false);
    expect(getApp(appId).name).toBe('官方应用测试');
    expect(apps.map((definition) => definition.id)).toContain(appId);
  });

  it.each([false, true])(
    'opens an installed official app with updateAvailable=%s',
    async (updateAvailable) => {
      const detail: ApiAppDetail = {
        ...app,
        updateAvailable,
        versions: [],
        reviews: [],
        canReview: false,
      };
      vi.spyOn(api, 'appDetail').mockResolvedValue(detail);
      await loadCatalog([{ ...app, updateAvailable }]);

      useDesktopStore.getState().openApp('app-store');
      render(<Desktop />);
      fireEvent.click(await screen.findByRole('button', { name: /^官方应用测试 (已安装|可更新)/ }));
      fireEvent.click(await screen.findByRole('button', { name: '打开' }));

      expect(await screen.findByText('官方窗口内容')).toBeInTheDocument();
      expect(useDesktopStore.getState().windows.map((window) => window.appId)).toEqual([
        'app-store',
        appId,
      ]);
    },
  );

  it('installs and opens a remote catalog entry that shares a manifest ID', async () => {
    await signIn({ ...user, roles: ['owner'] });
    const remote: ApiAppDetail = {
      ...app,
      distribution: 'remote',
      installed: false,
      versions: [],
      reviews: [],
      canReview: false,
    };
    const installedRemote = { ...remote, installed: true };
    await loadCatalog([remote]);
    vi.spyOn(api, 'install').mockResolvedValueOnce(installResponse);
    vi.spyOn(api, 'apps').mockResolvedValueOnce({ items: [installedRemote] });
    vi.spyOn(api, 'appDetail').mockResolvedValueOnce(remote).mockResolvedValueOnce(installedRemote);
    vi.spyOn(api, 'createAppSession').mockResolvedValueOnce({
      sessionId: 'remote-session',
      appId,
      title: remote.name,
      entryUrl: 'https://remote.example.test/app',
      origin: 'https://remote.example.test',
      permissions: [],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    useDesktopStore.getState().openApp('app-store');
    render(<Desktop />);
    fireEvent.click(await screen.findByRole('button', { name: /^官方应用测试 免费/ }));
    fireEvent.click(await screen.findByRole('button', { name: '安装' }));
    fireEvent.click(await screen.findByRole('button', { name: '打开' }));

    expect(await screen.findByRole('dialog', { name: remote.name })).toBeInTheDocument();
    expect(useDesktopStore.getState().windows[1]).toMatchObject({
      appId: 'remote-app',
      remoteApp: { appId, origin: 'https://remote.example.test' },
    });
  });

  it('refreshes the stale marketplace Open action to renewal on an expired click', async () => {
    await signIn({ ...user, roles: ['owner'] });
    const end = Date.now() + 300_000;
    const detail: ApiAppDetail = {
      ...paidApp(),
      currentPeriodEnd: new Date(end).toISOString(),
      versions: [],
      reviews: [],
      canReview: false,
    };
    const expired = { ...detail, subscriptionStatus: 'expired' };
    await loadCatalog([detail]);
    vi.spyOn(api, 'apps').mockResolvedValueOnce({ items: [expired] });
    vi.spyOn(api, 'appDetail').mockResolvedValueOnce(detail).mockResolvedValueOnce(expired);

    useDesktopStore.getState().openApp('app-store');
    render(<Desktop />);
    fireEvent.click(await screen.findByRole('button', { name: /^官方应用测试 已安装/ }));
    const open = await screen.findByRole('button', { name: '打开' });
    vi.spyOn(Date, 'now').mockReturnValue(end);
    fireEvent.click(open);

    await waitFor(() => {
      const header = screen.getByRole('heading', { name: app.name, level: 1 }).closest('header');
      expect(within(header!).getByRole('button', { name: '续订 ¥1/月' })).toBeEnabled();
    });
    expect(screen.queryByRole('button', { name: '打开' })).not.toBeInTheDocument();
    expect(useDesktopStore.getState().windows.map((window) => window.appId)).toEqual(['app-store']);
  });

  it('shows renewal after an expired marketplace detail rerenders without a catalog refresh', async () => {
    await signIn({ ...user, roles: ['owner'] });
    const end = Date.now() + 300_000;
    const detail: ApiAppDetail = {
      ...paidApp(),
      currentPeriodEnd: new Date(end).toISOString(),
      versions: [],
      reviews: [],
      canReview: false,
    };
    await loadCatalog([detail]);
    vi.spyOn(api, 'appDetail').mockResolvedValueOnce(detail);

    useDesktopStore.getState().openApp('app-store');
    const view = render(<Desktop />);
    fireEvent.click(await screen.findByRole('button', { name: /^官方应用测试 已安装/ }));
    expect(await screen.findByRole('button', { name: '打开' })).toBeEnabled();

    vi.spyOn(Date, 'now').mockReturnValue(end);
    view.rerender(<Desktop />);

    expect(screen.queryByRole('button', { name: '打开' })).not.toBeInTheDocument();
    const renewalActions = screen.getAllByRole('button', { name: '续订 ¥1/月' });
    expect(renewalActions).toHaveLength(2);
    renewalActions.forEach((button) => expect(button).toBeEnabled());
    expect(screen.getAllByText('订阅已到期')).toHaveLength(2);
  });

  it('blocks direct launches when the active catalog lacks an installation', async () => {
    await loadCatalog([]);
    await launchApp(appId);
    useDesktopStore.getState().openApp(appId);
    expect(savedWindowIds()).toEqual([]);

    await loadCatalog([{ ...app, installed: false }]);
    await launchApp(appId);
    useDesktopStore.getState().openApp(appId);
    expect(useDesktopStore.getState().windows.map((window) => window.appId)).toEqual(['app-store']);
  });

  it('restores the same window only after confirming the installation on the new session', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    const [firstId] = savedWindowIds();
    expect(firstId).toBeDefined();

    useSessionStore.getState().signOut('test session ended');
    await signIn();
    expect(savedWindowIds()).toEqual([]);
    useDesktopStore.getState().setTheme('light');

    await loadCatalog([app]);
    expect(savedWindowIds()).toEqual([firstId]);
    expect(useDesktopStore.getState().activeId).toBe(firstId);
  });

  it('drops a persisted window when the confirmed catalog omits it', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    expect(savedWindowIds()).toHaveLength(1);
    useSessionStore.getState().signOut('test session ended');
    await signIn();

    await loadCatalog([]);
    await loadCatalog([app]);

    expect(savedWindowIds()).toEqual([]);
  });

  it('holds an official window while a same-account sign-in replaces its catalog', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    const [firstId] = savedWindowIds();
    expect(firstId).toBeDefined();

    await signIn();
    useDesktopStore.getState().openApp(appId);
    expect(savedWindowIds()).toEqual([]);

    await loadCatalog([app]);
    expect(savedWindowIds()).toEqual([firstId]);
  });

  it('revokes the open window after uninstall even if an older request returns later', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    expect(savedWindowIds()).toHaveLength(1);

    let finishCatalog!: (catalog: { items: ApiApp[] }) => void;
    vi.spyOn(api, 'apps').mockImplementationOnce(
      () => new Promise((resolve) => (finishCatalog = resolve)),
    );
    const olderRequest = useSessionStore.getState().loadApps();
    vi.spyOn(api, 'uninstallApp').mockResolvedValueOnce(undefined);
    const outcome = await useSessionStore.getState().uninstallApp(appId);
    expect(outcome).toEqual({ ok: true });
    expect(savedWindowIds()).toEqual([]);

    finishCatalog({ items: [app] });
    await olderRequest;
    await launchApp(appId);
    useDesktopStore.getState().openApp(appId);
    expect(useDesktopStore.getState().windows.map((window) => window.appId)).not.toContain(appId);

    useSessionStore.getState().signOut('test session ended');
    await signIn();
    await loadCatalog([{ ...app, installed: false }]);
    expect(useDesktopStore.getState().windows.map((window) => window.appId)).not.toContain(appId);
  });

  it('reconfirms an official installation from the catalog before opening it', async () => {
    await loadCatalog([{ ...app, installed: false }]);
    vi.spyOn(api, 'install').mockResolvedValueOnce(installResponse);
    vi.spyOn(api, 'apps').mockResolvedValueOnce({ items: [{ ...app, installedVersion: '1.0.1' }] });

    expect(await useSessionStore.getState().installApp(appId)).toEqual({ ok: true });
    expect(useSessionStore.getState().apps[0]?.installedVersion).toBe('1.0.1');
    useDesktopStore.getState().openApp(appId);

    expect(useDesktopStore.getState().windows.map((window) => window.appId)).toEqual([appId]);
  });

  it('keeps access revoked when a delayed install success arrives after a newer uninstall', async () => {
    const uninstalled = { ...app, installed: false };
    await loadCatalog([uninstalled]);
    let finishInstall!: (install: ApiInstall) => void;
    vi.spyOn(api, 'install').mockImplementationOnce(
      () => new Promise((resolve) => (finishInstall = resolve)),
    );
    const pendingInstall = useSessionStore.getState().installApp(appId);
    await loadCatalog([uninstalled]);
    vi.spyOn(api, 'apps').mockResolvedValueOnce({ items: [uninstalled] });

    finishInstall(installResponse);

    expect(await pendingInstall).toMatchObject({ ok: false });
    useDesktopStore.getState().openApp(appId);
    expect(savedWindowIds()).toEqual([]);
  });

  it.each(['active', 'trialing'])(
    'closes a paid official window when its %s period ends',
    async (status) => {
      vi.useFakeTimers();
      await loadCatalog([paidApp(status)]);
      await launchApp(appId);
      expect(savedWindowIds()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(savedWindowIds()).toEqual([]);
    },
  );

  it('rejects a paid launch if the clock reaches expiry before the timer runs', async () => {
    vi.useFakeTimers();
    const paid = paidApp();
    await loadCatalog([paid]);
    vi.setSystemTime(new Date(paid.currentPeriodEnd!));

    await launchApp(appId);
    useDesktopStore.getState().openApp(appId);

    expect(useDesktopStore.getState().windows.map((window) => window.appId)).toEqual(['app-store']);
  });

  it('discards a saved paid window when the restored catalog has an expired period', async () => {
    vi.useFakeTimers();
    const paid = paidApp();
    await loadCatalog([paid]);
    await launchApp(appId);
    expect(savedWindowIds()).toHaveLength(1);

    useSessionStore.getState().signOut('test session ended');
    vi.setSystemTime(new Date(paid.currentPeriodEnd!));
    await signIn();
    await loadCatalog([paid]);

    expect(savedWindowIds()).toEqual([]);
  });

  it.each([undefined, 'invalid period'])(
    'requires a valid paid period end (%s)',
    async (currentPeriodEnd) => {
      await loadCatalog([{ ...paidApp(), currentPeriodEnd }]);
      useDesktopStore.getState().openApp(appId);
      expect(savedWindowIds()).toEqual([]);
    },
  );

  it('closes the official window after access to the catalog is forbidden', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    expect(savedWindowIds()).toHaveLength(1);

    vi.spyOn(api, 'apps').mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'tenant mismatch'));
    await useSessionStore.getState().loadApps();
    useDesktopStore.getState().openApp(appId);

    expect(savedWindowIds()).toEqual([]);
  });

  it('restores the internal workspace only for the same authorized account', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    const [firstId] = savedWindowIds();
    expect(firstId).toBeDefined();

    switchDesktopWorkspace('personal');
    useDesktopStore.getState().openApp(appId);
    expect(savedWindowIds()).toEqual([]);
    switchDesktopWorkspace('internal');
    expect(savedWindowIds()).toEqual([firstId]);

    await signIn({ ...user, orgId: 'other-org' });
    expect(savedWindowIds()).toEqual([]);
    await loadCatalog([app]);
    expect(savedWindowIds()).toEqual([]);
  });

  it('discards the saved internal window if its installation is revoked while away', async () => {
    await loadCatalog([app]);
    await launchApp(appId);
    expect(savedWindowIds()).toHaveLength(1);

    switchDesktopWorkspace('personal');
    await loadCatalog([{ ...app, installed: false }]);
    await loadCatalog([app]);
    switchDesktopWorkspace('internal');

    expect(savedWindowIds()).toEqual([]);
  });
});
