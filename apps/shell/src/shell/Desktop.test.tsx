import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiUser } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { Desktop } from './Desktop';
import { switchDesktopAccount, switchDesktopWorkspace, useDesktopStore } from './desktopStore';

// jsdom has the dialog element but no native modal lifecycle.
const needsModalShim = !HTMLDialogElement.prototype.showModal;
beforeAll(() => {
  if (!needsModalShim) return;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterAll(() => {
  if (!needsModalShim) return;
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

const user: ApiUser = {
  id: 'desktop-user',
  orgId: 'desktop-org',
  email: 'desktop@example.test',
  displayName: 'Desktop User',
  roles: ['owner'],
  permissions: [],
};

beforeEach(() => {
  window.localStorage.clear();
  useSessionStore.setState({
    status: 'signedIn',
    token: 'desktop-token',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user,
    apps: [],
    appsLoading: false,
    appsError: null,
  });
  useDesktopStore.getState().resetDesktop();
  switchDesktopWorkspace('internal');
  vi.spyOn(api, 'apps').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'employees').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'desktopTasks').mockResolvedValue({ items: [] });
  vi.spyOn(api, 'notifications').mockResolvedValue({ items: [] });
});

afterEach(() => {
  cleanup();
  useDesktopStore.getState().resetDesktop();
  useSessionStore.getState().signOut('test reset');
  vi.restoreAllMocks();
});

function openDesktopMenu() {
  const wallpaper = screen.getByRole('button', { name: /切换壁纸/ });
  fireEvent.contextMenu(wallpaper, { clientX: 120, clientY: 90 });
  return screen.getByRole('menu', { name: '桌面菜单' });
}

describe('desktop context menu', () => {
  it('closes every window from the desktop menu', () => {
    useDesktopStore.getState().openApp('system-files');
    useDesktopStore.getState().openApp('system-settings');
    render(<Desktop />);

    expect(useDesktopStore.getState().windows).toHaveLength(2);
    const menu = openDesktopMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: '关闭全部窗口' }));

    expect(menu).not.toBeInTheDocument();
    expect(useDesktopStore.getState().windows).toEqual([]);
  });

  it('resets the desktop after confirmation', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    useDesktopStore.setState({
      hiddenShortcuts: ['system-files'],
      shortcutSpots: { 'system-files': { col: 1, row: 1 } },
    });
    useDesktopStore.getState().openApp('system-files');
    render(<Desktop />);

    openDesktopMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: '重置桌面' }));

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('重置桌面'));
    expect(useDesktopStore.getState().windows).toEqual([]);
    expect(useDesktopStore.getState().nextZ).toBe(1);
    expect(useDesktopStore.getState().hiddenShortcuts).toEqual([]);
    expect(useDesktopStore.getState().shortcutSpots).toEqual({});
  });

  it('keeps the layout when the reset is cancelled', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    useDesktopStore.getState().openApp('system-files');
    render(<Desktop />);

    openDesktopMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: '重置桌面' }));

    expect(useDesktopStore.getState().windows).toHaveLength(1);
  });

  it('disables closing all windows when none are open', () => {
    render(<Desktop />);

    openDesktopMenu();

    expect(screen.getByRole('menuitem', { name: '关闭全部窗口' })).toBeDisabled();
  });

  it('skips disabled items with the arrow keys', () => {
    render(<Desktop />);
    const menu = openDesktopMenu();

    expect(screen.getByRole('menuitem', { name: '下一张壁纸' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: '个性化…' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: '重置桌面' })).toHaveFocus();
  });

  it('removes a shortcut from the desktop and restores the icons', () => {
    render(<Desktop />);

    fireEvent.contextMenu(screen.getByRole('button', { name: '打开文件' }), {
      clientX: 100,
      clientY: 100,
    });
    const menu = screen.getByRole('menu', { name: '文件菜单' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: '从桌面移除' }));

    expect(screen.queryByRole('button', { name: '打开文件' })).not.toBeInTheDocument();
    expect(useDesktopStore.getState().hiddenShortcuts).toContain('system-files');

    openDesktopMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: '还原桌面图标' }));

    expect(screen.getByRole('button', { name: '打开文件' })).toBeInTheDocument();
    expect(useDesktopStore.getState().hiddenShortcuts).toEqual([]);
  });

  it('requires confirmation for the exact personal app and keeps other shortcuts', async () => {
    const item = {
      id: '32d6863c-a2bb-4a60-8fe1-746e2917c018',
      name: '临时应用',
      releasedVersionId: 'v1',
      description: '',
    };
    const other = { ...item, id: '32d6863c-a2bb-4a60-8fe1-746e2917c019', name: '保留应用' };
    const list = vi.spyOn(api, 'personalApps').mockResolvedValue({ items: [item, other] });
    vi.spyOn(api, 'personalApp').mockResolvedValue(item);
    vi.spyOn(api, 'personalAppVersions').mockResolvedValue({
      items: [{ appId: item.id, id: 'v1', versionNumber: 1, createdAt: '' }],
    });
    const remove = vi.spyOn(api, 'deletePersonalApp').mockResolvedValue();
    render(<Desktop />);
    const openConfirmation = async () => {
      fireEvent.contextMenu(await screen.findByRole('button', { name: '打开临时应用' }));
      fireEvent.click(screen.getByRole('menuitem', { name: '删除应用…' }));
      const dialog = await screen.findByRole('alertdialog', { name: '删除「临时应用」？' });
      await waitFor(() =>
        expect(within(dialog).getByRole('button', { name: '确认删除' })).toBeEnabled(),
      );
      return within(dialog);
    };
    const dialog = await openConfirmation();
    expect(dialog.getByText(/所有版本（含草稿）/)).toBeVisible();
    expect(dialog.getByText(/Linux 程序独立数据卷/)).toBeVisible();
    fireEvent.click(dialog.getByRole('button', { name: '取消' }));
    expect(remove).not.toHaveBeenCalled();
    const confirmed = await openConfirmation();
    list.mockResolvedValue({ items: [other] });
    fireEvent.click(confirmed.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '打开临时应用' })).not.toBeInTheDocument(),
    );
    expect(remove).toHaveBeenCalledExactlyOnceWith('desktop-token', user.orgId, item.id);
    expect(screen.getByRole('button', { name: '打开保留应用' })).toBeVisible();
  });

  it.each([
    [409, 'PERSONAL_APP_BUILD_ACTIVE', '应用正在制作中，请在制作完成或取消后重试。'],
    [
      503,
      'PERSONAL_PROGRAM_CLEANUP_UNAVAILABLE',
      '应用程序暂时无法停止，应用仍然保留，请稍后重试。',
    ],
  ] as const)('keeps the app and explains deletion failure %s', async (status, code, message) => {
    const item = {
      id: '32d6863c-a2bb-4a60-8fe1-746e2917c018',
      name: '临时应用',
      releasedVersionId: 'v1',
      description: '',
    };
    vi.spyOn(api, 'personalApps').mockResolvedValue({ items: [item] });
    vi.spyOn(api, 'personalApp').mockResolvedValue(item);
    vi.spyOn(api, 'personalAppVersions').mockResolvedValue({ items: [] });
    const remove = vi
      .spyOn(api, 'deletePersonalApp')
      .mockRejectedValue(new ApiError(status, code, ''));
    render(<Desktop />);
    act(() =>
      useDesktopStore.getState().requestPersonalAppDeletion({ appId: item.id, title: item.name }),
    );
    const confirm = screen.getByRole('button', { name: '确认删除' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(confirm).toBeEnabled();
    expect(screen.getByRole('button', { name: '打开临时应用' })).toBeInTheDocument();
  });

  it('blocks a stale receipt whose authoritative target changed', async () => {
    const id = '32d6863c-a2bb-4a60-8fe1-746e2917c018';
    vi.spyOn(api, 'personalApp').mockResolvedValue({ id, name: '已改名', description: '' });
    const remove = vi.spyOn(api, 'deletePersonalApp').mockResolvedValue();
    render(<Desktop />);
    act(() =>
      useDesktopStore.getState().requestPersonalAppDeletion({ appId: id, title: '旧名字' }),
    );
    expect(await screen.findByText('应用名称已变更，请按当前名称重新发起删除。')).toBeVisible();
    expect(screen.getByRole('button', { name: '确认删除' })).toBeDisabled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('closes a window from its taskbar menu', () => {
    useDesktopStore.getState().openApp('system-files');
    render(<Desktop />);

    fireEvent.contextMenu(screen.getByRole('button', { name: '文件' }), {
      clientX: 200,
      clientY: 800,
    });
    const menu = screen.getByRole('menu', { name: '文件任务栏菜单' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: '关闭窗口' }));

    expect(useDesktopStore.getState().windows).toEqual([]);
  });

  it('minimizes and restores a window from its taskbar menu', () => {
    useDesktopStore.getState().openApp('system-files');
    render(<Desktop />);

    fireEvent.contextMenu(screen.getByRole('button', { name: '文件' }), {
      clientX: 200,
      clientY: 800,
    });
    fireEvent.click(screen.getByRole('menuitem', { name: '最小化' }));
    expect(useDesktopStore.getState().windows[0]?.minimized).toBe(true);

    fireEvent.contextMenu(screen.getByRole('button', { name: '文件' }), {
      clientX: 200,
      clientY: 800,
    });
    fireEvent.click(screen.getByRole('menuitem', { name: '还原' }));
    expect(useDesktopStore.getState().windows[0]?.minimized).toBe(false);
  });

  it('opens the desktop menu from the keyboard', () => {
    render(<Desktop />);
    const wallpaper = screen.getByRole('button', { name: /切换壁纸/ });
    wallpaper.focus();

    fireEvent.keyDown(wallpaper, { key: 'F10', shiftKey: true });

    expect(screen.getByRole('menu', { name: '桌面菜单' })).toBeInTheDocument();
  });
});

describe('desktop notifications', () => {
  afterEach(() => {
    switchDesktopAccount(null);
  });

  it('shows a toast for a pushed notification', () => {
    switchDesktopAccount({ orgId: 'desktop-org', id: 'desktop-user' });
    useDesktopStore.setState({ notifyEnabled: true, dndEnabled: false, toasts: [] });
    render(<Desktop />);

    act(() => {
      useDesktopStore.getState().pushNotification('同步完成', '远程应用已就绪');
    });

    const toasts = screen.getByRole('region', { name: '桌面通知' });
    expect(toasts).toHaveTextContent('同步完成');
    expect(toasts).toHaveTextContent('远程应用已就绪');
  });

  it('suppresses the toast while do not disturb is on', () => {
    switchDesktopAccount({ orgId: 'desktop-org', id: 'desktop-user' });
    useDesktopStore.setState({ notifyEnabled: true, dndEnabled: true, toasts: [] });
    render(<Desktop />);

    act(() => {
      useDesktopStore.getState().pushNotification('同步完成', '远程应用已就绪');
    });

    expect(screen.queryByRole('region', { name: '桌面通知' })).not.toBeInTheDocument();
  });

  it('keeps the notification but skips the toast when desktop notifications are off', () => {
    switchDesktopAccount({ orgId: 'desktop-org', id: 'desktop-user' });
    useDesktopStore.setState({ notifyEnabled: false, dndEnabled: false, toasts: [] });
    render(<Desktop />);

    act(() => {
      useDesktopStore.getState().pushNotification('同步完成', '远程应用已就绪');
    });

    expect(screen.queryByRole('region', { name: '桌面通知' })).not.toBeInTheDocument();
    expect(useDesktopStore.getState().notifications[0]?.title).toBe('同步完成');
  });
});
