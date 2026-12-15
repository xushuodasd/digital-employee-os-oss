import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiUser } from './api/client';
import App from './App';
import { useSessionStore } from './session/sessionStore';
import { useDesktopStore } from './shell/desktopStore';

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const appDefaults = {
  plan: 'free' as const,
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

const sessionApps: ApiApp[] = [
  {
    ...appDefaults,
    id: 'app-store',
    name: '应用市场',
    version: '1.0.0',
    type: 'native',
    category: 'market',
    entry: 'apps/app-store',
    permissions: ['app.read'],
    installed: true,
  },
  {
    ...appDefaults,
    id: 'bid-radar',
    name: '标讯雷达',
    version: '1.0.0',
    type: 'native',
    category: 'sales',
    entry: 'apps/bid-radar',
    permissions: ['bid.read'],
    installed: true,
  },
];

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as Response;
}

function resetSession() {
  useSessionStore.setState({
    status: 'checking',
    token: null,
    expiresAt: null,
    user: null,
    apps: [],
    appsLoading: false,
    appsError: null,
    installing: null,
    audit: [],
    auditLoading: false,
    auditError: null,
    error: null,
  });
}

function signInFixture(account = user, token = 'token-1') {
  useSessionStore.setState({
    status: 'signedIn',
    token,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: account,
    apps: sessionApps,
  });
}

beforeEach(() => {
  window.history.replaceState(null, '', '/console/os');
  resetSession();
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('renews a browser session before the access token expires', async () => {
    window.history.replaceState(null, '', '/');
    vi.useFakeTimers();
    signInFixture();
    useSessionStore.setState({ apps: [] });
    const next = {
      token: 'renewed',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      user,
    };
    const fetchMock = vi.fn().mockResolvedValue(reply(next));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(useSessionStore.getState()).toMatchObject({ status: 'signedIn', ...next });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      '/v1/auth/browser/restore',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('renews immediately on focus after the tab slept past token expiry', async () => {
    window.history.replaceState(null, '', '/');
    vi.useFakeTimers();
    signInFixture();
    useSessionStore.setState({ apps: [] });
    const next = {
      token: 'resumed',
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      user,
    };
    const fetchMock = vi.fn().mockResolvedValue(reply(next));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    vi.setSystemTime(Date.now() + 75_000);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(useSessionStore.getState()).toMatchObject({ status: 'signedIn', ...next });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([['  Demo Owner  '], ['  ']])(
    'shows the signed-in account entry on the homepage for display name %j',
    async (displayName) => {
      window.history.replaceState(null, '', '/');
      signInFixture();
      useSessionStore.setState({ user: { ...user, displayName } });
      render(<App />);

      const account = await screen.findByRole('link', { name: '用户中心' });
      expect(account).toHaveTextContent('用户中心');
      expect(account).toHaveAttribute('href', '/account');
    },
  );

  it.each([true, false])(
    'shows the account login with empty fields when DEV is %s',
    async (dev) => {
      vi.stubEnv('DEV', dev);
      render(<App />);

      expect(await screen.findByRole('heading', { name: '登录工作台' })).toBeInTheDocument();
      expect(screen.getByLabelText('邮箱')).toHaveValue('');
      expect(screen.getByLabelText('密码')).toHaveValue('');
      expect(screen.getByText('请使用七曜账号的邮箱和密码登录。')).toBeVisible();
      expect(screen.queryByText(/Demo Org|演示账号/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '登录' })).toBeInTheDocument();
    },
  );

  it('signs in and renders the desktop', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) {
        return reply({
          token: 'token-1',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          user,
        });
      }
      if (url.endsWith('/apps')) {
        return reply({ items: sessionApps });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await screen.findByRole('heading', { name: '登录工作台' });

    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'demo@deos.local' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'demo1234' } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    expect(await screen.findByRole('button', { name: '启动台' })).toBeInTheDocument();
  });

  it('renders the taskbar and dock entries', async () => {
    signInFixture();
    render(<App />);
    expect(await screen.findByRole('navigation', { name: '任务栏' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '启动台' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通知' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '账户菜单' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '快捷设置' })).not.toBeInTheDocument();
  });

  it('renders the Fluent desktop at /console/os without the legacy system shell', async () => {
    window.history.replaceState(null, '', '/console/os');
    signInFixture({ ...user, orgName: '测试组织', permissions: [] });
    const fetchMock = vi.fn(async (_input: string) => reply({ code: 'NOT_FOUND' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    expect(await screen.findByRole('navigation', { name: '任务栏' })).toBeVisible();
    expect(screen.getByRole('button', { name: '启动台' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '账户菜单' })).toBeInTheDocument();
    expect(document.querySelector('.desktop.system-workspace')).toBeNull();
  });

  it('normalizes the retired validation route to the Fluent desktop', async () => {
    window.history.replaceState(null, '', '/console/os/validation');
    signInFixture();
    render(<App />);
    expect(await screen.findByRole('navigation', { name: '任务栏' })).toBeVisible();
    expect(window.location.pathname).toBe('/console/os');
  });

  it('shows only the minimal app set in the launchpad', async () => {
    signInFixture();
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '启动台' }));
    const launchpad = await screen.findByRole('region', { name: '启动台' });
    expect(within(launchpad).getAllByRole('button')).toHaveLength(9);
    expect(within(launchpad).getByRole('button', { name: /^应用市场 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^文件 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^系统设置 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^终端 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^七曜巡星 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^巡星演示 / })).toBeVisible();
    expect(within(launchpad).getByRole('button', { name: /^我的应用 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^网页 / })).toBeInTheDocument();
    expect(within(launchpad).getByRole('button', { name: /^数字员工 / })).toBeInTheDocument();
    expect(
      within(launchpad).queryByRole('button', {
        name: /云端任务|标讯雷达|审批中心|每日简报|Vesper/,
      }),
    ).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索已安装应用' }), {
      target: { value: '巡星演示' },
    });
    expect(within(launchpad).getAllByRole('button')).toHaveLength(1);
    expect(within(launchpad).getByRole('button', { name: /^巡星演示 / })).toBeVisible();
  });

  it('keeps removed apps out of the app store when no apps are downloadable', async () => {
    signInFixture();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => reply({ code: 'NOT_FOUND' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '启动台' }));
    fireEvent.click(await screen.findByRole('button', { name: /^应用市场 / }));
    const store = await screen.findByRole('dialog', { name: '应用市场' });
    expect(await within(store).findByRole('heading', { name: '应用市场' })).toBeVisible();
    expect(within(store).queryByText('标讯雷达')).not.toBeInTheDocument();
    expect(within(store).queryByText('审批中心')).not.toBeInTheDocument();

    expect(within(store).queryByRole('button', { name: /^应用市场 / })).not.toBeInTheDocument();
    const detail = within(store).getByRole('main', { name: '应用目录' });
    expect(
      within(detail).queryByRole('heading', { level: 1, name: '应用市场' }),
    ).not.toBeInTheDocument();
    expect(await within(detail).findByText('暂无可下载的应用')).toBeVisible();
    expect(within(detail).queryByLabelText('搜索应用')).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls
        .map(([input]) => String(input))
        .filter((url) => url.endsWith('/orgs/org-1/apps/app-store')),
    ).toHaveLength(0);
  });

  it('keeps the removed brief routes out of the user center', async () => {
    window.history.replaceState(null, '', '/account');
    signInFixture();
    const fetchMock = vi.fn(async () => reply({ code: 'NOT_FOUND' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await screen.findByRole('navigation', { name: '控制台导航' });
    expect(screen.getByRole('link', { name: '七曜OS系统' })).toHaveAttribute(
      'href',
      '/console/os-system',
    );
    expect(screen.getByRole('link', { name: '下载桌面端' })).toHaveAttribute(
      'href',
      '/console/download',
    );
    expect(screen.queryByText('每日简报')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.flat().map(String).join(' ')).not.toContain('/daily-brief');
  });

  it.each([1, 2])(
    'keeps mapping edits when leaving or traversing back %i history entries is canceled',
    async (steps) => {
      window.history.replaceState(null, '', '/account');
      signInFixture();
      window.localStorage.setItem('deos.portal.theme.v1:["org-1","user-1"]', 'light');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith('/model-adapters')) return reply({ providers: [], models: [] });
          if (url.endsWith('/model-operations'))
            return reply({
              revision: 1,
              channels: [],
              models: [
                {
                  id: 'draft',
                  displayName: '原有映射',
                  enabled: false,
                  maxOutputTokens: 2048,
                  capabilities: ['chat'],
                  prices: [],
                  routes: [],
                },
              ],
            });
          return reply({ code: 'NOT_FOUND' }, 404);
        }),
      );
      const confirm = vi.fn(() => false);
      vi.stubGlobal('confirm', confirm);
      vi.stubGlobal('scrollTo', vi.fn());
      render(<App />);

      if (steps === 2) {
        fireEvent.click(await screen.findByRole('link', { name: '设置' }));
        fireEvent.click(screen.getByRole('link', { name: '打开个人资料' }));
        await act(async () => {
          const changed = new Promise((resolve) =>
            window.addEventListener('hashchange', resolve, { once: true }),
          );
          window.location.hash = 'portal-console-main';
          await changed;
        });
      }
      fireEvent.click(await screen.findByRole('link', { name: '模型配置' }));
      fireEvent.click(await screen.findByRole('button', { name: '模型映射' }));
      fireEvent.click(screen.getByRole('button', { name: /原有映射/ }));
      fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: '保留这项编辑' } });

      fireEvent.click(screen.getByRole('link', { name: '打开个人资料' }));
      fireEvent.click(screen.getByRole('button', { name: '退出登录' }));
      expect(screen.getByLabelText('显示名称')).toHaveValue('保留这项编辑');
      expect(window.location.pathname).toBe('/console/models');
      expect(confirm).toHaveBeenCalledTimes(2);

      act(() => window.history.go(-steps));
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(window.location.pathname).toBe('/console/models'));
      expect(screen.getByLabelText('显示名称')).toHaveValue('保留这项编辑');

      confirm.mockReturnValue(true);
      act(() => window.history.back());
      await waitFor(() => expect(window.location.pathname).toBe('/account'));
      expect(screen.queryByLabelText('显示名称')).not.toBeInTheDocument();
      expect(confirm).toHaveBeenCalledTimes(4);
      act(() => window.history.forward());
      fireEvent.click(await screen.findByRole('button', { name: '模型映射' }));
      fireEvent.click(screen.getByRole('button', { name: /原有映射/ }));
      expect(screen.getByLabelText('显示名称')).toHaveValue('原有映射');
      expect(confirm).toHaveBeenCalledTimes(4);
    },
    30_000,
  );

  it('maps the retired brief bookmark through sign-in to the OS route', async () => {
    window.history.replaceState(null, '', '/console/daily-brief?ref=saved');
    render(<App />);
    expect(await screen.findByRole('heading', { name: '登录工作台' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    expect(new URLSearchParams(window.location.search).get('next')).toBe('/console/os?ref=saved');
  });

  it('redirects the retired brief route to the OS desktop', async () => {
    window.history.replaceState(null, '', '/console/os/daily-brief');
    signInFixture();
    render(<App />);
    expect(await screen.findByRole('navigation', { name: '任务栏' })).toBeVisible();
    expect(window.location.pathname).toBe('/console/os');
    expect(screen.queryByRole('dialog', { name: '每日简报' })).not.toBeInTheDocument();
  });

  it('opens an app from the launchpad', async () => {
    signInFixture();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '启动台' }));
    fireEvent.click(await screen.findByRole('button', { name: /^文件 / }));
    expect(await screen.findByRole('dialog', { name: '文件' })).toBeInTheDocument();
  });

  it('opens the system apps from the launchpad', async () => {
    signInFixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/workspaces')) {
          return init?.method === 'POST'
            ? reply({
                id: 'workspace-1',
                orgId: user.orgId,
                kind: 'personal',
                desiredState: 'stopped',
                observedState: 'stopped',
                generation: 1,
              })
            : reply({ items: [] });
        }
        return reply({ code: 'NOT_FOUND' }, 404);
      }),
    );
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '启动台' }));
    fireEvent.click(await screen.findByRole('button', { name: /^系统设置 / }));
    expect(await screen.findByRole('dialog', { name: '系统设置' })).toBeVisible();

    fireEvent.click(await screen.findByRole('button', { name: '启动台' }));
    fireEvent.click(await screen.findByRole('button', { name: /^文件 / }));
    expect(await screen.findByRole('dialog', { name: '文件' })).toBeVisible();
    expect(screen.queryByText('应用加载失败，请关闭后重试。')).not.toBeInTheDocument();
  });

  it('opens an app from the command palette', async () => {
    signInFixture();
    render(<App />);
    await screen.findByRole('navigation', { name: '任务栏' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByPlaceholderText('搜索已安装应用');
    fireEvent.change(input, { target: { value: '系统设置' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: '系统设置' })).toBeInTheDocument();
  });

  it('toggles the theme from the account menu', async () => {
    signInFixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/audit?')
          ? reply({ items: [], limit: 20, offset: 0 })
          : reply({ code: 'NOT_FOUND' }, 404),
      ),
    );
    const { container } = render(<App />);
    const account = await screen.findByRole('button', { name: '账户菜单' });
    const desktop = container.querySelector('.desktop');
    expect(desktop).toHaveAttribute('data-theme', 'dark');
    fireEvent.click(account);
    fireEvent.click(await screen.findByRole('button', { name: '浅色' }));
    expect(desktop).toHaveAttribute('data-theme', 'light');
  });

  it('isolates the workbench between accounts and organizations on the same browser', async () => {
    window.localStorage.setItem('deos.desktop.v1', JSON.stringify({ version: 1, theme: 'light' }));
    signInFixture();
    const { container } = render(<App />);
    await screen.findByRole('navigation', { name: '任务栏' });
    const firstDesktop = container.querySelector('.desktop');
    expect(firstDesktop).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem('deos.desktop.v1')).toBeNull();
    const notifyFromFirstAccount = useDesktopStore.getState().pushNotification;

    act(() => {
      const workbench = useDesktopStore.getState();
      workbench.setTheme('light');
      workbench.toggleLowPerf();
      workbench.openApp('system-settings');
      workbench.pushNotification('私人通知', '仅第一个账号可见');
    });
    expect(await screen.findByRole('dialog', { name: '系统设置' })).toBeInTheDocument();

    act(() => signInFixture({ ...user, id: 'user-2' }, 'token-2'));
    act(() => notifyFromFirstAccount('旧请求通知', '只属于上一会话'));
    const secondDesktop = container.querySelector('.desktop');
    expect(secondDesktop).not.toBe(firstDesktop);
    expect(secondDesktop).toHaveAttribute('data-theme', 'dark');
    expect(secondDesktop).toHaveAttribute('data-perf', 'normal');
    expect(screen.queryByRole('dialog', { name: '系统设置' })).not.toBeInTheDocument();
    const titles = useDesktopStore.getState().notifications.map(({ title }) => title);
    expect(titles).not.toContain('私人通知');
    expect(titles).not.toContain('旧请求通知');

    act(() => signInFixture({ ...user, orgId: 'org-2' }, 'token-3'));
    expect(container.querySelector('.desktop')).toHaveAttribute('data-theme', 'dark');
    expect(screen.queryByRole('dialog', { name: '系统设置' })).not.toBeInTheDocument();

    act(() => signInFixture());
    act(() => notifyFromFirstAccount('旧请求通知', '只属于上一会话'));
    expect(useDesktopStore.getState().notifications.map(({ title }) => title)).not.toContain(
      '旧请求通知',
    );
    expect(container.querySelector('.desktop')).toHaveAttribute('data-theme', 'light');
    expect(container.querySelector('.desktop')).toHaveAttribute('data-perf', 'low');
    expect(await screen.findByRole('dialog', { name: '系统设置' })).toBeInTheDocument();

    act(() => useSessionStore.getState().signOut('登录已过期，请重新登录'));
    expect(useDesktopStore.getState()).toMatchObject({
      windows: [],
      notifications: [],
      theme: 'dark',
      lowPerf: false,
    });
  });
});
