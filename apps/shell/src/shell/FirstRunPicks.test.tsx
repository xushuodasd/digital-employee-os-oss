import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiUser } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { useDesktopStore } from './desktopStore';
import { FirstRunPicks } from './FirstRunPicks';
import { launchApp } from './launcher';

const launcherMock = vi.hoisted(() => ({ launchApp: vi.fn() }));

vi.mock('./launcher', () => ({
  launchApp: launcherMock.launchApp,
}));

const appDefaults = {
  version: '1.0.0',
  type: 'native',
  category: 'office',
  entry: 'apps/official',
  permissions: [],
  plan: 'free' as const,
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
  distribution: 'builtin' as const,
};

function catalogApp(id: string, name: string, installed: boolean): ApiApp {
  return { ...appDefaults, id, name, installed };
}

function catalog(installedId?: string): ApiApp[] {
  return [
    catalogApp('official-meeting', 'AI 会议纪要', installedId === 'official-meeting'),
    catalogApp(
      'official-policy-intelligence',
      '政策、情报员工',
      installedId === 'official-policy-intelligence',
    ),
    catalogApp('official-quote', '方案报价生成器', installedId === 'official-quote'),
  ];
}

function userWith(roles: string[]): ApiUser {
  return {
    id: 'user-1',
    orgId: 'org-1',
    email: 'demo@deos.local',
    displayName: 'Demo User',
    roles,
  };
}

function firstRunRegion(): HTMLElement {
  return screen.getByRole('region', { name: '首次使用推荐' });
}

beforeEach(() => {
  window.localStorage.clear();
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-1',
    user: userWith(['owner']),
    apps: catalog(),
    appsLoading: false,
    appsError: null,
  });
  useDesktopStore.setState({
    workspaceId: 'internal',
    windows: [],
    activeId: null,
    nextZ: 1,
    appStoreTarget: null,
    firstRunDismissed: false,
  });
  launcherMock.launchApp.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FirstRunPicks', () => {
  it('opens an installed and authorized choice, then dismisses the picks', () => {
    useSessionStore.setState({ apps: catalog('official-meeting') });
    render(<FirstRunPicks />);

    const region = firstRunRegion();
    expect(within(region).getByText('开始')).toBeVisible();
    expect(within(region).queryByText('先做一件有用的事')).toBeNull();
    expect(within(region).queryByRole('button', { name: '关闭首次使用推荐' })).toBeNull();
    expect(within(region).queryByText('去安装')).toBeNull();

    fireEvent.click(within(region).getByRole('button', { name: /^会议纪要：打开/ }));

    expect(launchApp).toHaveBeenCalledWith('official-meeting');
    expect(useDesktopStore.getState().firstRunDismissed).toBe(true);
    expect(screen.queryByRole('region', { name: '首次使用推荐' })).toBeNull();
  });

  it('sends an uninstalled choice to the exact market detail without installing it', () => {
    render(<FirstRunPicks />);

    fireEvent.click(within(firstRunRegion()).getByRole('button', { name: /^政策简报：去安装/ }));

    expect(launchApp).not.toHaveBeenCalled();
    const desktop = useDesktopStore.getState();
    expect(desktop.appStoreTarget).toBe('official-policy-intelligence');
    expect(desktop.windows.map(({ appId }) => appId)).toContain('app-store');
    expect(desktop.firstRunDismissed).toBe(true);
  });

  it('lets a viewer see the detail path and names the admin requirement in the accessible name', () => {
    useSessionStore.setState({ user: userWith(['viewer']) });
    render(<FirstRunPicks />);

    const region = firstRunRegion();
    const quote = within(region).getByRole('button', { name: /^方案报价：查看详情/ });
    expect(quote.getAttribute('aria-label')).toContain('安装需管理员');

    fireEvent.click(quote);

    expect(launchApp).not.toHaveBeenCalled();
    expect(useDesktopStore.getState().appStoreTarget).toBe('official-quote');
  });

  it('stays hidden while the real catalog is loading or after dismissal', () => {
    useSessionStore.setState({ appsLoading: true });
    const { rerender } = render(<FirstRunPicks />);
    expect(screen.queryByRole('region', { name: '首次使用推荐' })).toBeNull();

    useSessionStore.setState({ appsLoading: false });
    rerender(<FirstRunPicks />);
    expect(firstRunRegion()).toBeInTheDocument();

    useDesktopStore.setState({ firstRunDismissed: true });
    rerender(<FirstRunPicks />);

    expect(screen.queryByRole('region', { name: '首次使用推荐' })).toBeNull();
  });
});
