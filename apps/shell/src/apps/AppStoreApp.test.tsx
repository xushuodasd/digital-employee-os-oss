import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiApp, type ApiAppDetail, type ApiUser } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { syncDesktopOfficialApps, useDesktopStore } from '../shell/desktopStore';
import { WindowFrame } from '../shell/WindowFrame';
import AppStoreApp from './AppStoreApp';

const user: ApiUser = {
  id: 'market-user',
  orgId: 'market-org',
  email: 'market@example.test',
  displayName: 'Market User',
  roles: ['owner'],
};

const appDefaults = {
  version: '1.0.0',
  type: 'native',
  permissions: [],
  installed: true,
  plan: 'free' as const,
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

function marketApp(id: string, name: string, category: string): ApiApp {
  return { ...appDefaults, id, name, category, entry: `apps/${id}` };
}

const catalog: ApiApp[] = [
  marketApp('system-files', '文件', 'sales'),
  marketApp('system-settings', '系统设置', 'operations'),
  marketApp('system-terminal', '终端', 'content'),
];

function seedCatalog({
  apps = catalog,
  appsLoading = false,
  appsError = null,
}: {
  apps?: ApiApp[];
  appsLoading?: boolean;
  appsError?: string | null;
} = {}) {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'market-token',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user,
    apps,
    appsLoading,
    appsError,
    coreVersion: '1.0.0',
    installing: null,
    audit: [],
    auditLoading: false,
    auditError: null,
    error: null,
  });
}

function stubCoarsePointer() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  useDesktopStore.setState({ appStoreTarget: null });
  seedCatalog();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AppStoreApp focus lifecycle', () => {
  it('focuses the stable Market heading on open without selecting a card', async () => {
    render(<AppStoreApp active />);

    const heading = screen.getByRole('heading', { name: '应用市场', level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.body).not.toHaveFocus();
    expect(screen.getByLabelText('搜索应用')).not.toHaveFocus();
    expect(screen.getByRole('main', { name: '应用目录' })).toBeInTheDocument();
    expect(screen.queryByRole('main', { name: '应用详情' })).not.toBeInTheDocument();
  });

  it('does not take focus from another window', () => {
    const otherWindow = document.createElement('button');
    otherWindow.textContent = '另一个窗口';
    document.body.append(otherWindow);
    otherWindow.focus();

    render(<AppStoreApp active={false} />);

    expect(otherWindow).toHaveFocus();
    otherWindow.remove();
  });

  it('moves focus to search after an explicit Retry instead of losing it to BODY', async () => {
    seedCatalog({ apps: [], appsError: '目录加载失败' });
    render(<AppStoreApp active />);

    const heading = screen.getByRole('heading', { name: '应用市场', level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());

    const retry = screen.getByRole('button', { name: '重新加载' });
    retry.focus();
    vi.spyOn(api, 'apps').mockResolvedValueOnce({ items: catalog, coreVersion: '1.0.0' });
    fireEvent.click(retry);

    const search = await screen.findByLabelText('搜索应用');
    await waitFor(() => expect(search).toHaveFocus());
    expect(screen.getByRole('button', { name: '全部' })).not.toHaveFocus();
  });

  it('does not reclaim focus for ordinary filter and search changes', async () => {
    const view = render(<AppStoreApp active />);
    const heading = screen.getByRole('heading', { name: '应用市场', level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());

    const sales = screen.getByRole('button', { name: '销售增长' });
    sales.focus();
    fireEvent.click(sales);
    view.rerender(<AppStoreApp active />);
    expect(sales).toHaveFocus();

    const search = screen.getByLabelText('搜索应用');
    search.focus();
    fireEvent.change(search, { target: { value: '文件' } });
    expect(search).toHaveFocus();
    expect(heading).not.toHaveFocus();
  });

  const headingEntrySetups: Array<[string, () => void]> = [
    ['coarse pointer', stubCoarsePointer],
    [
      'narrow viewport',
      () => {
        vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(480);
      },
    ],
  ];

  it.each(headingEntrySetups)(
    'keeps the stable heading after Retry on %s',
    async (_label, arrange) => {
      arrange();
      seedCatalog({ apps: [], appsError: '目录加载失败' });
      render(<AppStoreApp active />);

      const heading = screen.getByRole('heading', { name: '应用市场', level: 2 });
      await waitFor(() => expect(heading).toHaveFocus());

      const retry = screen.getByRole('button', { name: '重新加载' });
      vi.spyOn(api, 'apps').mockResolvedValueOnce({ items: catalog, coreVersion: '1.0.0' });
      fireEvent.click(retry);

      const search = await screen.findByLabelText('搜索应用');
      await waitFor(() => expect(heading).toHaveFocus());
      expect(search).not.toHaveFocus();
    },
  );
});

describe('AppStoreApp installed shortcuts', () => {
  it('lists installed apps first and confirms uninstall from the card', async () => {
    const installed = marketApp('system-files', '文件', 'sales');
    const available = { ...marketApp('system-terminal', '终端', 'content'), installed: false };
    seedCatalog({ apps: [available, installed] });
    const uninstall = vi.spyOn(api, 'uninstallApp').mockResolvedValue(undefined as never);
    vi.spyOn(api, 'apps').mockResolvedValue({
      items: [available, { ...installed, installed: false }],
      coreVersion: '1.0.0',
    });

    render(<AppStoreApp active />);

    const group = await screen.findByRole('region', { name: '已安装的应用' });
    const card = within(group).getByText('文件').closest('.store-app-card') as HTMLElement;
    expect(within(card).getByRole('button', { name: '打开' })).toBeInTheDocument();

    fireEvent.click(within(card).getByRole('button', { name: '卸载' }));
    expect(within(card).getByRole('button', { name: '确认' })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: '取消' }));
    expect(within(card).getByRole('button', { name: '卸载' })).toBeInTheDocument();

    fireEvent.click(within(card).getByRole('button', { name: '卸载' }));
    fireEvent.click(within(card).getByRole('button', { name: '确认' }));

    await waitFor(() =>
      expect(uninstall).toHaveBeenCalledWith('market-token', 'market-org', 'system-files'),
    );
    expect(await screen.findByText('文件 已卸载，应用数据保留。')).toBeInTheDocument();
  });

  it('installs from the card and moves the app into the installed group', async () => {
    const available = { ...marketApp('system-files', '文件', 'sales'), installed: false };
    seedCatalog({ apps: [available] });
    const install = vi.spyOn(api, 'install').mockResolvedValue({} as never);
    vi.spyOn(api, 'apps').mockResolvedValue({
      items: [{ ...available, installed: true }],
      coreVersion: '1.0.0',
    });

    render(<AppStoreApp active />);

    const card = screen.getByText('文件').closest('.store-app-card') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: '安装' }));

    await waitFor(() => expect(install).toHaveBeenCalled());
    expect(await screen.findByRole('region', { name: '已安装的应用' })).toBeInTheDocument();
    expect(await screen.findByText('文件 已安装，可从启动台或任务栏打开。')).toBeInTheDocument();
  });
});

describe('AppStoreApp detail retry', () => {
  it('reloads a failed detail GET in place and preserves focus back to the card', async () => {
    const detail: ApiAppDetail = {
      ...marketApp('system-files', '文件', 'sales'),
      description: '浏览工作区文件和任务产物',
      versions: [],
      reviews: [],
      canReview: false,
    };
    const appDetail = vi
      .spyOn(api, 'appDetail')
      .mockRejectedValueOnce(new ApiError(503, 'HTTP_ERROR', '请求失败（503）'))
      .mockResolvedValueOnce(detail);

    render(<AppStoreApp active />);
    const heading = screen.getByRole('heading', { name: '应用市场', level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: /文件/ }));

    const retry = await screen.findByRole('button', { name: '重新加载详情' });
    expect(appDetail).toHaveBeenCalledTimes(1);
    expect(appDetail).toHaveBeenLastCalledWith('market-token', 'market-org', 'system-files');
    await waitFor(() => expect(screen.getByRole('button', { name: '返回应用市场' })).toHaveFocus());

    retry.focus();
    fireEvent.click(retry);

    const detailMain = screen.getByRole('main', { name: '应用详情' });
    await waitFor(() => expect(detailMain).toHaveFocus());

    expect(await screen.findByRole('heading', { name: '文件', level: 1 })).toBeInTheDocument();
    expect(appDetail).toHaveBeenCalledTimes(2);
    expect(appDetail).toHaveBeenLastCalledWith('market-token', 'market-org', 'system-files');
    expect(detailMain).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '返回应用市场' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /文件/ })).toHaveFocus());
  });
});

describe('AppStoreApp trusted builtin launch handoff', () => {
  afterEach(() => {
    useDesktopStore.getState().closeAll();
    syncDesktopOfficialApps(null);
    document.querySelectorAll('[data-test-market-window]').forEach((element) => element.remove());
  });

  it('hands focus to the exact builtin target from the installed app 打开 button', async () => {
    useDesktopStore.getState().closeAll();
    const official: ApiApp = {
      ...marketApp('official-sleep', '睡眠监测器', 'content'),
      distribution: 'builtin',
    };
    seedCatalog({ apps: [official] });
    syncDesktopOfficialApps([official]);
    vi.spyOn(api, 'appDetail').mockResolvedValue({
      ...official,
      description: '导入本地睡眠记录或模拟数据',
      versions: [],
      reviews: [],
      canReview: false,
    });

    const marketWindow = document.createElement('div');
    marketWindow.className = 'window';
    marketWindow.dataset.testMarketWindow = '';
    document.body.append(marketWindow);
    render(<AppStoreApp active />, { container: marketWindow });

    const heading = screen.getByRole('heading', { name: '应用市场', level: 2 });
    await waitFor(() => expect(heading).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: /睡眠监测器/ }));

    const back = await screen.findByRole('button', { name: '返回应用市场' });
    await waitFor(() => expect(back).toHaveFocus());
    const open = await screen.findByRole('button', { name: '打开' });
    expect(open).toHaveAttribute('data-open-app-target', 'official-sleep');
    // Other Market controls never become trusted launch handoffs.
    expect(back).not.toHaveAttribute('data-open-app-target');

    open.focus();
    fireEvent.click(open);

    const target = useDesktopStore.getState().windows.find((win) => win.appId === 'official-sleep');
    expect(target).toBeDefined();

    const { container } = render(<WindowFrame active win={target!} />);
    const content = container.querySelector<HTMLElement>('.window-content')!;
    await waitFor(() => expect(content).toHaveFocus());
  });
});
