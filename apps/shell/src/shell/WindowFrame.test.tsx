import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiApp } from '../api/client';
import { switchDesktopAccount, syncDesktopOfficialApps, useDesktopStore } from './desktopStore';
import { WindowFrame } from './WindowFrame';

afterEach(() => {
  useDesktopStore.getState().closeAll();
  document.querySelectorAll('[data-test-previous-window]').forEach((element) => element.remove());
});

function previousWindowButton(target?: string) {
  const previous = document.createElement('div');
  previous.className = 'window';
  previous.dataset.testPreviousWindow = '';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '打开';
  if (target) {
    button.dataset.openAppTarget = target;
  }
  previous.append(button);
  document.body.append(previous);
  button.focus();
  return button;
}

async function nextFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

it('resizes and snaps from keyboard focus on the frame title', async () => {
  useDesktopStore.getState().openApp('system-xunxing');
  const readWindow = () => useDesktopStore.getState().windows[0]!;
  const initial = readWindow();
  const { container } = render(<WindowFrame active win={initial} />);
  const maximize = screen.getByRole('button', { name: '最大化' });
  maximize.focus();
  expect(fireEvent.keyDown(maximize, { key: 'ArrowLeft', altKey: true })).toBe(true);
  expect(readWindow().snap).toBeNull();

  const title = container.querySelector<HTMLElement>('.window-titlebar')!;
  title.focus();

  fireEvent.keyDown(title, { key: 'ArrowLeft', altKey: true, shiftKey: true });
  await waitFor(() => expect(readWindow().w).toBeLessThan(initial.w));
  const floating = readWindow();
  fireEvent.keyDown(title, { key: 'ArrowLeft', altKey: true });
  expect(readWindow().snap).toBe('left');
  fireEvent.keyDown(title, { key: 'ArrowUp', altKey: true });
  expect(readWindow().maximized).toBe(true);
  fireEvent.keyDown(title, { key: 'ArrowDown', altKey: true });
  expect(readWindow()).toMatchObject({ w: floating.w, x: floating.x, snap: null });
  expect(title).toHaveFocus();
});

it('passes window focus into the app store entry point', async () => {
  useDesktopStore.getState().openApp('app-store');
  const win = useDesktopStore.getState().windows[0]!;
  render(<WindowFrame active win={win} />);

  const store = await screen.findByRole('dialog', { name: '应用市场' });
  await waitFor(() =>
    expect(within(store).getByRole('heading', { name: '应用市场', level: 2 })).toHaveFocus(),
  );
});

it('hands entry focus out of the previous window for the exact trusted target', async () => {
  useDesktopStore.getState().openApp('system-files');
  const win = useDesktopStore.getState().windows[0]!;
  const opener = previousWindowButton('system-files');

  const { container } = render(<WindowFrame active win={win} />);
  const content = container.querySelector<HTMLElement>('.window-content')!;

  await waitFor(() => expect(content).toHaveFocus());
  expect(opener).not.toHaveFocus();
});

it('keeps focus in a previous window when the trusted target does not match', async () => {
  useDesktopStore.getState().openApp('system-files');
  const win = useDesktopStore.getState().windows[0]!;
  const opener = previousWindowButton('system-settings');

  const { container } = render(<WindowFrame active win={win} />);
  const content = container.querySelector<HTMLElement>('.window-content')!;

  await nextFrame();
  expect(opener).toHaveFocus();
  expect(content).not.toHaveFocus();
});

it('keeps focus on an unrelated previous-window control without a launch marker', async () => {
  useDesktopStore.getState().openApp('system-files');
  const win = useDesktopStore.getState().windows[0]!;
  const opener = previousWindowButton();

  const { container } = render(<WindowFrame active win={win} />);
  const content = container.querySelector<HTMLElement>('.window-content')!;

  await nextFrame();
  expect(opener).toHaveFocus();
  expect(content).not.toHaveFocus();
});

it('hands focus to an already-open target when the trusted button activates it', async () => {
  useDesktopStore.getState().openApp('system-files');
  const win = useDesktopStore.getState().windows[0]!;
  useDesktopStore.setState({ activeId: 'another-window' });
  const opener = previousWindowButton('system-files');

  const { container, rerender } = render(<WindowFrame active={false} win={win} />);
  const content = container.querySelector<HTMLElement>('.window-content')!;
  await nextFrame();
  expect(opener).toHaveFocus();

  useDesktopStore.getState().focusWindow(win.id);
  rerender(<WindowFrame active win={win} />);

  await waitFor(() => expect(content).toHaveFocus());
});

it('keeps taskbar focus when an unrelated activation does not come from a launch button', async () => {
  useDesktopStore.getState().openApp('system-files');
  const win = useDesktopStore.getState().windows[0]!;
  useDesktopStore.setState({ activeId: 'another-window' });
  const taskbar = document.createElement('button');
  taskbar.type = 'button';
  taskbar.textContent = '文件';
  taskbar.dataset.testPreviousWindow = '';
  document.body.append(taskbar);
  taskbar.focus();

  const { container, rerender } = render(<WindowFrame active={false} win={win} />);
  const content = container.querySelector<HTMLElement>('.window-content')!;
  await nextFrame();

  useDesktopStore.getState().focusWindow(win.id);
  rerender(<WindowFrame active win={win} />);

  await nextFrame();
  expect(taskbar).toHaveFocus();
  expect(content).not.toHaveFocus();
});

describe('restored window entry focus', () => {
  const account = { orgId: 'org-entry-restore', id: 'user-entry-restore' };
  const policyApp: ApiApp = {
    id: 'official-policy-intelligence',
    name: '政策、情报员工',
    version: '1.0.0',
    type: 'native',
    category: 'AI',
    entry: 'apps/official-policy-intelligence',
    permissions: [],
    installed: true,
    distribution: 'builtin',
    plan: 'free',
    priceCents: 0,
    trialDays: 0,
    ratingAvg: 0,
    ratingCount: 0,
    updateAvailable: false,
  };

  afterEach(() => {
    syncDesktopOfficialApps(null);
    switchDesktopAccount(null);
    window.localStorage.clear();
  });

  it('leaves a restored mount at body while delayed authorized windows arrive', async () => {
    const key = `deos.desktop.v2:${encodeURIComponent(account.orgId)}:${encodeURIComponent(account.id)}`;
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        windows: [
          {
            id: 'restored-policy',
            appId: 'official-policy-intelligence',
            x: 64,
            y: 72,
            w: 900,
            h: 600,
            z: 2,
            minimized: false,
            maximized: false,
            snap: null,
          },
          {
            id: 'restored-settings',
            appId: 'system-settings',
            x: 96,
            y: 96,
            w: 760,
            h: 560,
            z: 1,
            minimized: false,
            maximized: false,
            snap: null,
          },
        ],
        nextZ: 3,
        theme: 'dark',
        lowPerf: false,
        wallpaperIndex: 0,
      }),
    );

    // Catalog GET is still held: only the persisted Settings window is visible.
    switchDesktopAccount(account);
    const restored = useDesktopStore.getState();
    const settings = restored.windows.find((win) => win.appId === 'system-settings')!;
    expect(restored.activeId).toBe(settings.id);
    expect(restored.entryFocusWindowId).toBeNull();
    expect(document.body).toHaveFocus();

    const settingsView = render(<WindowFrame active win={settings} />);
    const settingsContent = settingsView.container.querySelector<HTMLElement>('.window-content')!;
    await nextFrame();
    expect(document.body).toHaveFocus();
    expect(settingsContent).not.toHaveFocus();

    // The authorized Policy window is restored in front without requesting any
    // generic entry handover for either the restored or the delayed window.
    syncDesktopOfficialApps([policyApp]);
    const reconciled = useDesktopStore.getState();
    const policy = reconciled.windows.find((win) => win.appId === 'official-policy-intelligence')!;
    expect(reconciled.activeId).toBe(policy.id);
    expect(reconciled.entryFocusWindowId).toBeNull();

    settingsView.rerender(<WindowFrame active={false} win={settings} />);
    const policyView = render(<WindowFrame active win={policy} />);
    const policyContent = policyView.container.querySelector<HTMLElement>('.window-content')!;
    await nextFrame();
    expect(document.body).toHaveFocus();
    expect(settingsContent).not.toHaveFocus();
    expect(policyContent).not.toHaveFocus();
  });
});
