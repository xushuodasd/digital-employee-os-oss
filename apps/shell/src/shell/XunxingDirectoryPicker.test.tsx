import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import XunxingDirectoryPicker from './XunxingDirectoryPicker';

type Call = { url: string; method: string; body: unknown };

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    blob: async () => new Blob([typeof body === 'string' ? body : JSON.stringify(body)]),
  } as Response;
}

function installFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function requestedPath(url: string): string | null {
  return new URL(url, 'http://localhost').searchParams.get('path');
}

const rootItems = [
  { name: 'projects', path: 'projects', isDir: true, size: 0 },
  { name: 'docs', path: 'docs', isDir: true, size: 0 },
  { name: 'notes.txt', path: 'notes.txt', isDir: false, size: 12 },
];

const projectItems = [
  { name: '账本', path: 'projects/账本', isDir: true, size: 0 },
  { name: 'readme.md', path: 'projects/readme.md', isDir: false, size: 4 },
];

function foldersByPath(path: string | null) {
  if (!path) return rootItems;
  if (path === 'projects') return projectItems;
  return [];
}

function renderPicker(overrides: Partial<ComponentProps<typeof XunxingDirectoryPicker>> = {}) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(
    <XunxingDirectoryPicker
      token="token-1"
      orgId="org-1"
      workspaceId="ws-personal"
      initialPath=""
      onSelect={onSelect}
      onClose={onClose}
      {...overrides}
    />,
  );
  return { onSelect, onClose };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('XunxingDirectoryPicker', () => {
  it('lists only folders at the workspace root', async () => {
    installFetch((call) => reply({ items: foldersByPath(requestedPath(call.url)) }));
    renderPicker();

    expect(await screen.findByRole('button', { name: 'projects' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'docs' })).toBeVisible();
    expect(screen.queryByText('notes.txt')).not.toBeInTheDocument();
  });

  it('opens a folder and requests its path', async () => {
    const calls = installFetch((call) => reply({ items: foldersByPath(requestedPath(call.url)) }));
    renderPicker();

    fireEvent.click(await screen.findByRole('button', { name: 'projects' }));

    expect(await screen.findByRole('button', { name: '账本' })).toBeVisible();
    expect(screen.queryByText('readme.md')).not.toBeInTheDocument();
    expect(
      calls.some((call) => call.method === 'GET' && requestedPath(call.url) === 'projects'),
    ).toBe(true);
  });

  it('selects the current directory, including the workspace root', async () => {
    installFetch((call) => reply({ items: foldersByPath(requestedPath(call.url)) }));
    const { onSelect } = renderPicker();

    fireEvent.click(await screen.findByRole('button', { name: '选择当前目录' }));
    expect(onSelect).toHaveBeenLastCalledWith('');

    fireEvent.click(screen.getByRole('button', { name: 'projects' }));
    fireEvent.click(await screen.findByRole('button', { name: '选择当前目录' }));
    expect(onSelect).toHaveBeenLastCalledWith('projects');
  });

  it('creates a folder inside the current path and refreshes the listing', async () => {
    const calls = installFetch((call) => {
      if (call.method === 'POST' && call.url.includes('/files/mkdir')) {
        return reply(undefined, 204);
      }
      const path = requestedPath(call.url);
      const items = foldersByPath(path);
      return reply({
        items:
          path === 'projects'
            ? [...items, { name: '账本', path: 'projects/账本', isDir: true, size: 0 }]
            : items,
      });
    });
    renderPicker();

    fireEvent.click(await screen.findByRole('button', { name: 'projects' }));
    fireEvent.click(await screen.findByRole('button', { name: '新建文件夹' }));

    const name = screen.getByRole('textbox', { name: '文件夹名称' });
    fireEvent.change(name, { target: { value: '账本' } });
    fireEvent.submit(name.closest('form') as HTMLFormElement);

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'POST' &&
            call.url.includes('/files/mkdir') &&
            JSON.stringify(call.body) === JSON.stringify({ path: 'projects/账本' }),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        calls.filter((call) => call.method === 'GET' && requestedPath(call.url) === 'projects')
          .length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it('reports an unreadable workspace and retries', async () => {
    let attempts = 0;
    installFetch((call) => {
      if (call.method !== 'GET') return reply(undefined, 204);
      attempts += 1;
      return attempts === 1
        ? reply({ code: 'INTERNAL', message: 'boom' }, 500)
        : reply({ items: rootItems });
    });
    renderPicker();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('无法读取工作区目录');

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('button', { name: 'projects' })).toBeVisible();
    expect(attempts).toBe(2);
  });

  it('closes on Escape', async () => {
    installFetch((call) => reply({ items: foldersByPath(requestedPath(call.url)) }));
    const { onClose } = renderPicker();
    const dialog = await screen.findByRole('dialog', { name: '选择工作目录' });

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape even when focus is outside the dialog', async () => {
    installFetch((call) => reply({ items: foldersByPath(requestedPath(call.url)) }));
    const { onClose } = renderPicker();
    await screen.findByRole('dialog', { name: '选择工作目录' });

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab and Shift+Tab focus inside the dialog', async () => {
    installFetch((call) => reply({ items: foldersByPath(requestedPath(call.url)) }));
    const { onSelect } = renderPicker();
    const dialog = await screen.findByRole('dialog', { name: '选择工作目录' });
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled])'));
    expect(controls.length).toBeGreaterThan(1);
    const first = controls[0] as HTMLElement;
    const last = controls[controls.length - 1] as HTMLElement;

    last.focus();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });
});
