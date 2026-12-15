import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiUser } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { DesktopSurface } from './DesktopSurface';
import { useDesktopStore } from './desktopStore';
import { launchApp } from './launcher';

const launcherMock = vi.hoisted(() => {
  const icon = () => null;
  return {
    launchApp: vi.fn(),
    apps: [
      { id: 'app-store', name: '应用市场', description: '发现、试用、安装企业应用', icon },
      { id: 'system-personal-apps', name: '我的应用', description: '管理个人应用', icon },
      { id: 'system-files', name: '文件', description: '浏览工作区文件和任务产物', icon },
      { id: 'system-settings', name: '系统设置', description: '七曜 OS 桌面与 Linux 容器', icon },
      { id: 'system-terminal', name: '终端', description: '打开个人 Linux 工作区的命令行', icon },
      {
        id: 'system-xunxing',
        name: '七曜巡星',
        description: '与个人工作区的巡星代理对话，随时查看计划与运行',
        icon,
      },
    ],
  };
});

vi.mock('./launcher', () => ({
  useInstalledDesktopApps: () => launcherMock.apps,
  launchApp: launcherMock.launchApp,
}));

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

// jsdom does not implement PointerEvent; a minimal MouseEvent subclass carries
// the pointerId the component tracks.
class PointerEventPolyfill extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

class ResizeObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function shortcut(name: string): HTMLElement {
  return screen.getByRole('button', { name: `打开${name}` });
}

function drag(element: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent.pointerDown(element, {
    pointerId: 1,
    button: 0,
    clientX: from.x,
    clientY: from.y,
  });
  fireEvent.pointerMove(element, {
    pointerId: 1,
    button: 0,
    clientX: to.x,
    clientY: to.y,
  });
  fireEvent.pointerUp(element, {
    pointerId: 1,
    button: 0,
    clientX: to.x,
    clientY: to.y,
  });
}

beforeEach(() => {
  if (typeof globalThis.PointerEvent === 'undefined') {
    vi.stubGlobal('PointerEvent', PointerEventPolyfill);
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList?.contains('desktop-shortcuts-grid')) {
      // 288px => four 72px columns x four 72px rows.
      return makeRect(0, 0, 288, 288);
    }
    return makeRect(0, 0, 0, 0);
  });
  useSessionStore.setState({ user });
  useDesktopStore.setState({
    windows: [],
    activeId: null,
    shortcutSpots: {},
    hiddenShortcuts: [],
  });
  vi.mocked(launchApp).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DesktopSurface', () => {
  it('renders five shortcuts on column-major 72px spots', () => {
    render(<DesktopSurface />);

    const nav = screen.getByRole('navigation', { name: '桌面快捷方式' });
    const buttons = within(nav).getAllByRole('button');
    expect(buttons).toHaveLength(5);
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      '打开应用市场',
      '打开文件',
      '打开系统设置',
      '打开终端',
      '打开七曜巡星',
    ]);
    expect(buttons.map((button) => ({ left: button.style.left, top: button.style.top }))).toEqual([
      { left: '216px', top: '0px' },
      { left: '216px', top: '72px' },
      { left: '216px', top: '144px' },
      { left: '216px', top: '216px' },
      { left: '144px', top: '0px' },
    ]);
  });

  it('keeps the date, clock and greeting on the desktop', () => {
    render(<DesktopSurface />);

    const now = new Date();
    const monthDay = new Intl.DateTimeFormat('zh-CN', {
      month: 'long',
      day: 'numeric',
    }).format(now);
    const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now);
    expect(screen.getByText(`${monthDay} ${weekday}`)).toBeInTheDocument();
    expect(screen.getByText(/Demo Owner/)).toBeInTheDocument();
    expect(screen.getByText(/^\d{2}:\d{2}$/)).toBeInTheDocument();
    expect(shortcut('七曜巡星')).toBeInTheDocument();
  });

  it('selects only the clicked shortcut', () => {
    render(<DesktopSurface />);

    const appStore = shortcut('应用市场');
    fireEvent.click(appStore);

    expect(appStore).toHaveClass('is-selected');
    expect(shortcut('文件')).not.toHaveClass('is-selected');
    expect(shortcut('系统设置')).not.toHaveClass('is-selected');
    expect(shortcut('终端')).not.toHaveClass('is-selected');
  });

  it('launches an app on double click', () => {
    render(<DesktopSurface />);

    fireEvent.doubleClick(shortcut('应用市场'));

    expect(launchApp).toHaveBeenCalledWith('app-store');
  });

  it('launches an app with Enter and Space and prevents the default action', () => {
    render(<DesktopSurface />);
    const appStore = shortcut('应用市场');

    expect(fireEvent.keyDown(appStore, { key: 'Enter' })).toBe(false);
    expect(launchApp).toHaveBeenCalledWith('app-store');

    vi.mocked(launchApp).mockClear();
    expect(fireEvent.keyDown(appStore, { key: ' ' })).toBe(false);
    expect(launchApp).toHaveBeenCalledWith('app-store');
  });

  it('reports a right-clicked shortcut', () => {
    const onShortcutMenu = vi.fn();
    render(<DesktopSurface onShortcutMenu={onShortcutMenu} />);

    fireEvent.contextMenu(shortcut('应用市场'), { clientX: 10, clientY: 20 });

    expect(onShortcutMenu).toHaveBeenCalledWith({
      appId: 'app-store',
      appName: '应用市场',
      x: -8,
      y: 20,
    });
  });

  it('opens the shortcut menu from the keyboard', () => {
    const onShortcutMenu = vi.fn();
    render(<DesktopSurface onShortcutMenu={onShortcutMenu} />);

    fireEvent.keyDown(shortcut('应用市场'), { key: 'F10', shiftKey: true });

    expect(onShortcutMenu).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'app-store', appName: '应用市场' }),
    );
  });

  it('hides shortcuts removed from the desktop', () => {
    useDesktopStore.setState({ hiddenShortcuts: ['app-store'] });
    render(<DesktopSurface />);

    expect(screen.queryByRole('button', { name: '打开应用市场' })).not.toBeInTheDocument();
    expect(shortcut('文件')).toBeInTheDocument();
  });

  it('moves a dragged shortcut to the cell under the pointer', () => {
    render(<DesktopSurface />);

    drag(shortcut('应用市场'), { x: 226, y: 10 }, { x: 82, y: 82 });

    expect(useDesktopStore.getState().shortcutSpots['app-store']).toEqual({
      col: 2,
      row: 1,
    });
  });

  it('does not move a shortcut for movement below the drag threshold', () => {
    render(<DesktopSurface />);

    drag(shortcut('应用市场'), { x: 226, y: 10 }, { x: 228, y: 12 });

    expect(useDesktopStore.getState().shortcutSpots).toEqual({});
  });

  it('ignores a right-button pointer drag', () => {
    render(<DesktopSurface />);
    const appStore = shortcut('应用市场');

    fireEvent.pointerDown(appStore, {
      pointerId: 1,
      button: 2,
      clientX: 226,
      clientY: 10,
    });
    fireEvent.pointerMove(appStore, {
      pointerId: 1,
      button: 2,
      clientX: 298,
      clientY: 82,
    });
    fireEvent.pointerUp(appStore, {
      pointerId: 1,
      button: 2,
      clientX: 298,
      clientY: 82,
    });

    expect(useDesktopStore.getState().shortcutSpots).toEqual({});
  });

  it('cancels a drag without moving the shortcut', () => {
    render(<DesktopSurface />);
    const appStore = shortcut('应用市场');

    fireEvent.pointerDown(appStore, {
      pointerId: 1,
      button: 0,
      clientX: 226,
      clientY: 10,
    });
    fireEvent.pointerMove(appStore, {
      pointerId: 1,
      button: 0,
      clientX: 298,
      clientY: 82,
    });
    fireEvent.pointerCancel(appStore, {
      pointerId: 1,
      button: 0,
      clientX: 298,
      clientY: 82,
    });

    expect(useDesktopStore.getState().shortcutSpots).toEqual({});
  });

  it('drops onto the nearest free cell when the target is occupied', () => {
    render(<DesktopSurface />);

    // 终端 starts at (0,3). The mirrored rail maps this drop to logical (0,0),
    // which 应用市场 already occupies, so the shortcut takes the nearest free cell.
    drag(shortcut('终端'), { x: 226, y: 226 }, { x: 200, y: 10 });

    expect(useDesktopStore.getState().shortcutSpots['system-terminal']).toEqual({
      col: 1,
      row: 1,
    });
  });
});
