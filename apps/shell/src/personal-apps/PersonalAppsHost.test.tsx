import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '../session/sessionStore';
import { Desktop } from '../shell/Desktop';
import { useDesktopStore } from '../shell/desktopStore';
import PersonalAppsHost from './PersonalAppsHost';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useDesktopStore.getState().resetDesktop();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null });
});

it('previews a real version, explicitly adds it and reopens the same records', async () => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'scoped-token',
    user: { id: 'owner', orgId: 'org-1', displayName: 'Owner', email: '', roles: [] },
  });

  const calls: { path: string; method: string; body: unknown }[] = [];
  const collection = '/v1/orgs/org-1/personal-apps';
  const app = `${collection}/app-1`;
  const version = { id: 'v-1', appId: 'app-1', versionNumber: 1, createdAt: '' };
  const definition = {
    version: 1,
    kind: 'personal-records',
    title: '客诉登记',
    summary: '跟踪待处理的客诉。',
    fields: [{ key: 'subject', label: '事项', type: 'text', required: true }],
  };
  let published = false;
  const records: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer scoped-token');
      calls.push({ path, method, body });
      if (path === collection) {
        return Response.json({ items: [{ id: 'app-1', name: '客诉登记', description: '' }] });
      }
      if (path === `${app}/versions`) return Response.json({ items: [version] });
      if (path === `${app}/versions/v-1`) return Response.json({ ...version, definition });
      if (path === `${app}/release`) {
        if (method === 'PUT') published = true;
        return published
          ? Response.json({ appId: 'app-1', versionId: 'v-1', publishedAt: '' })
          : Response.json({ code: 'PERSONAL_APP_RELEASE_NOT_FOUND' }, { status: 404 });
      }
      if (path === `${app}/records?limit=200&offset=0`) return Response.json({ items: records });
      if (path === `${app}/records` && method === 'POST') {
        const record = { id: 'record-1', data: { subject: '等待回电' }, version: 1 };
        records.push(record);
        return Response.json(record, { status: 201 });
      }
      throw new Error(`Unexpected request ${method} ${path}`);
    }),
  );

  render(<PersonalAppsHost />);
  fireEvent.click(await screen.findByRole('button', { name: '客诉登记' }));
  const preview = await screen.findByRole('region', { name: '应用预览' });
  expect(within(preview).getByText('事项（必填）')).toBeVisible();
  expect(calls.some(({ path }) => path.includes('/records'))).toBe(false);
  fireEvent.click(within(preview).getByRole('button', { name: '添加到我的应用' }));

  fireEvent.click(await screen.findByRole('button', { name: '新建第一条记录' }));
  fireEvent.change(screen.getByRole('textbox', { name: /事项/ }), {
    target: { value: '等待回电' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(await screen.findByText('等待回电')).toBeVisible();
  expect(calls).toContainEqual({
    path: `${app}/release`,
    method: 'PUT',
    body: { versionId: 'v-1', expectedVersionId: '' },
  });
  expect(calls).toContainEqual({
    path: `${app}/records`,
    method: 'POST',
    body: { data: { subject: '等待回电' } },
  });

  fireEvent.click(screen.getByRole('button', { name: '返回我的应用' }));
  fireEvent.click(await screen.findByRole('button', { name: '客诉登记' }));
  expect(await screen.findByText('等待回电')).toBeVisible();
  expect(screen.queryByRole('button', { name: '添加到我的应用' })).not.toBeInTheDocument();

  const target = { appId: 'app-1', versionId: 'v-1', versionNumber: 1, title: '客诉登记' };
  act(() => useDesktopStore.getState().openPersonalAppFromCatalog({ ...target, preview: true }));
  expect(await screen.findByRole('region', { name: '应用预览' })).toBeVisible();
  expect(screen.queryByText('等待回电')).not.toBeInTheDocument();
  act(() => useDesktopStore.getState().openPersonalAppFromCatalog({ ...target, preview: false }));
  expect(await screen.findByText('等待回电')).toBeVisible();
});

it('opens owned program preview and release only in desktop windows', async () => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'scoped-token',
    user: { id: 'owner', orgId: 'org-1', displayName: 'Owner', email: '', roles: [] },
  });
  const collection = '/v1/orgs/org-1/personal-apps';
  const app = `${collection}/program-1`;
  const version = { id: 'v-1', appId: 'program-1', versionNumber: 1, createdAt: '' };
  const definition = {
    version: 1,
    kind: 'linux-web-program',
    title: '七曜小账程序',
    summary: '一个在 Linux 运行的程序。',
    digest: 'a'.repeat(64),
  };
  let published = false;
  vi.spyOn(window, 'open');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === collection) {
        return Response.json({
          items: [{ id: 'program-1', name: definition.title, description: '' }],
        });
      }
      if (path === `${app}/versions`) return Response.json({ items: [version] });
      if (path === `${app}/versions/v-1`) return Response.json({ ...version, definition });
      if (path === `${app}/release`) {
        if (method === 'PUT') published = true;
        return published
          ? Response.json({ appId: 'program-1', versionId: 'v-1', publishedAt: '' })
          : Response.json({ code: 'PERSONAL_APP_RELEASE_NOT_FOUND' }, { status: 404 });
      }
      throw new Error(`Unexpected request ${method} ${path}`);
    }),
  );

  render(<PersonalAppsHost />);
  fireEvent.click(await screen.findByRole('button', { name: definition.title }));

  const windowPreview = await screen.findByRole('button', { name: '在窗口预览' });
  expect(screen.queryByRole('button', { name: '预览程序' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '打开程序' })).not.toBeInTheDocument();

  fireEvent.click(windowPreview);
  expect(useDesktopStore.getState().windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        appId: 'personal-program',
        personalProgram: expect.objectContaining({
          appId: 'program-1',
          versionId: 'v-1',
          preview: true,
        }),
      }),
    ]),
  );

  fireEvent.click(await screen.findByRole('button', { name: '添加到我的应用' }));
  fireEvent.click(await screen.findByRole('button', { name: '在窗口打开' }));
  expect(useDesktopStore.getState().windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        appId: 'personal-program',
        personalProgram: expect.objectContaining({
          appId: 'program-1',
          versionId: 'v-1',
          preview: false,
        }),
      }),
    ]),
  );
  expect(window.open).not.toHaveBeenCalled();
});

it('opens the xunxing agent from the create tile', async () => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'scoped-token',
    user: { id: 'owner', orgId: 'org-1', displayName: 'Owner', email: '', roles: [] },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/v1/orgs/org-1/personal-apps') return Response.json({ items: [] });
      throw new Error(`Unexpected request ${path}`);
    }),
  );

  render(<PersonalAppsHost />);
  fireEvent.click(await screen.findByRole('button', { name: /制作新应用/ }));
  expect(useDesktopStore.getState().xunxingBuildRequested).toBe(true);

  expect(useDesktopStore.getState().windows).toEqual(
    expect.arrayContaining([expect.objectContaining({ appId: 'system-xunxing' })]),
  );
});

it.each(['catalog', 'receipt-open', 'receipt-preview', 'stale'])(
  'opens Linux apps with the correct session mode from %s',
  async (entry) => {
    const orgId = 'program-window-org';
    const userId = 'program-window-owner';
    useSessionStore.setState({
      status: 'signedIn',
      token: 'scoped-token',
      user: { id: userId, orgId, displayName: 'Owner', email: '', roles: [] },
      apps: [],
    });
    const collection = `/v1/orgs/${orgId}/personal-apps`;
    const appPath = `${collection}/program-1`;
    const versionPath = `${appPath}/versions/v-1`;
    const version = { id: 'v-1', appId: 'program-1', versionNumber: 1, createdAt: '' };
    const definition = {
      version: 1,
      kind: 'linux-web-program',
      title: '七曜小账程序',
      summary: '一个在 Linux 运行的程序。',
      digest: 'a'.repeat(64),
    };
    const origin = 'https://ws-example.localhost';
    const entryUrl = `${origin}/__deos/enter?ticket=fresh-fixture-ticket`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path === `/v1/orgs/${orgId}/apps`) return Response.json({ items: [] });
        if (path === collection) {
          return Response.json({ items: [{ id: 'program-1', name: definition.title }] });
        }
        if (path === `${appPath}/versions`) return Response.json({ items: [version] });
        if (path === `${appPath}/release`)
          return Response.json({ appId: 'program-1', versionId: 'v-1' });
        if (path === versionPath) return Response.json({ ...version, definition });
        if (path === `${versionPath}/web-session`) {
          expect(JSON.parse(String(init?.body))).toEqual({
            preview: entry === 'receipt-preview',
            mode: 'window',
          });
          expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer scoped-token');
          return Response.json({ orgId, userId, origin, entryUrl }, { status: 201 });
        }
        throw new Error(`Unexpected request ${path}`);
      }),
    );

    if (entry === 'catalog') {
      useDesktopStore.getState().openApp('system-personal-apps');
    } else {
      useDesktopStore.getState().openPersonalAppFromCatalog({
        appId: 'program-1',
        versionId: entry === 'stale' ? 'v-old' : 'v-1',
        versionNumber: 1,
        title: definition.title,
        preview: entry === 'receipt-preview',
      });
    }
    render(<Desktop />);
    if (entry === 'stale') {
      expect(await screen.findByText(/此回执对应的版本已不可用/)).toBeVisible();
      expect(screen.queryByTitle(definition.title)).not.toBeInTheDocument();
      return;
    }
    if (entry === 'catalog') {
      fireEvent.click(await screen.findByRole('button', { name: definition.title }));
      fireEvent.click(await screen.findByRole('button', { name: '在窗口打开' }));
    }

    const frame = await screen.findByTitle(definition.title);
    expect(frame).toHaveAttribute('src', entryUrl);
    expect(frame).toHaveAttribute('sandbox', 'allow-forms allow-scripts allow-same-origin');
    await waitFor(() => {
      const layout = localStorage.getItem(`deos.desktop.v2:${orgId}:${userId}`);
      expect(layout).toContain('program-1');
      expect(layout).not.toContain('fresh-fixture-ticket');
    });
  },
);
