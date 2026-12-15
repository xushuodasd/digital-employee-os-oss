import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiUser,
  ApiWebPage,
  ApiWorkspace,
  ApiWorkspaceRuntimePolicyView,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import SystemWeb from './SystemWeb';
import { useDesktopStore } from './desktopStore';

const apiMock = vi.hoisted(() => ({
  ensureWorkspace: vi.fn(),
  listWorkspaces: vi.fn(),
  getWorkspaceRuntimePolicy: vi.fn(),
  webFetch: vi.fn(),
  webSavePage: vi.fn(),
}));

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: apiMock };
});

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const workspace: ApiWorkspace = {
  id: 'ws-personal',
  orgId: 'org-1',
  kind: 'personal',
  desiredState: 'running',
  observedState: 'ready',
  generation: 1,
};

const pageFixture: ApiWebPage = {
  url: 'https://example.com/article',
  finalUrl: 'https://example.com/article',
  title: '示例页面',
  text: '这是正文内容。',
  links: [
    { text: '另一页', url: 'https://example.com/next' },
    { text: '危险链接', url: 'javascript:alert(1)' },
  ],
  tables: [{ headers: ['名称', '数量'], rows: [['苹果', '3']] }],
  contentType: 'text/html',
  notice: 'none',
  truncated: false,
  fetchedAt: '2026-12-05T00:00:00Z',
};

function runtimePolicy(
  overrides: Partial<ApiWorkspaceRuntimePolicyView> = {},
): ApiWorkspaceRuntimePolicyView {
  return {
    idleTimeoutSeconds: null,
    networkMode: 'deployment',
    revision: 1,
    canManage: true,
    idleAvailable: true,
    networkStatus: 'applied',
    networkModes: ['deployment', 'private', 'disabled'],
    webAccessEnabled: true,
    webAccessAvailable: true,
    ...overrides,
  };
}

beforeEach(() => {
  useDesktopStore.setState({ workspaceId: 'personal' });
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user,
  });
  apiMock.ensureWorkspace.mockReset().mockResolvedValue(workspace);
  apiMock.listWorkspaces.mockReset().mockResolvedValue({ items: [workspace] });
  apiMock.getWorkspaceRuntimePolicy.mockReset().mockResolvedValue(runtimePolicy());
  apiMock.webFetch.mockReset().mockResolvedValue(pageFixture);
  apiMock.webSavePage.mockReset().mockResolvedValue({ path: 'web/示例页面.md', bytes: 12 });
});

async function renderReader() {
  render(<SystemWeb active />);
  return screen.findByLabelText('网址');
}

async function fetchFixture(input = 'https://example.com') {
  const address = await renderReader();
  fireEvent.change(address, { target: { value: input } });
  fireEvent.keyDown(address, { key: 'Enter' });
  await screen.findByRole('heading', { name: pageFixture.title });
}

describe('SystemWeb', () => {
  it('TestRendersFetchedPage', async () => {
    await fetchFixture();

    expect(apiMock.webFetch).toHaveBeenCalledWith(
      'token-1',
      'org-1',
      'ws-personal',
      'https://example.com',
      expect.any(AbortSignal),
    );
    expect(screen.getByRole('heading', { name: '示例页面' })).toBeInTheDocument();
    expect(screen.getByText('这是正文内容。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '另一页' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '苹果' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '3' })).toBeInTheDocument();
  });

  it('TestFollowsLinkInWindow', async () => {
    await fetchFixture();

    fireEvent.click(screen.getByRole('button', { name: '另一页' }));

    await waitFor(() => {
      expect(apiMock.webFetch).toHaveBeenLastCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        'https://example.com/next',
        expect.any(AbortSignal),
      );
    });
  });

  it('TestFailedBackKeepsHistoryIndex', async () => {
    apiMock.webFetch
      .mockResolvedValueOnce(pageFixture)
      .mockResolvedValueOnce({ ...pageFixture, title: '第二页', links: [] })
      .mockRejectedValueOnce(new Error('back failed'));

    const address = await renderReader();
    fireEvent.change(address, { target: { value: 'https://example.com/first' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    await screen.findByRole('heading', { name: '示例页面' });

    fireEvent.change(address, { target: { value: 'https://example.com/second' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    await screen.findByRole('heading', { name: '第二页' });

    // 后退到第一篇失败：页面保持第二篇，历史索引也不能前进到第一篇。
    fireEvent.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => {
      expect(apiMock.webFetch).toHaveBeenLastCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        'https://example.com/first',
        expect.any(AbortSignal),
      );
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('抓取失败，请重试。');
    expect(screen.getByRole('heading', { name: '第二页' })).toBeInTheDocument();
    // 索引仍在第二篇：后退仍可用（index>0），前进仍禁用（index 是最后一项）。
    expect(screen.getByRole('button', { name: '后退' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '前进' })).toBeDisabled();
  });

  it('TestShowsDisabledState', async () => {
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValue(
      runtimePolicy({ webAccessEnabled: false, webAccessAvailable: true }),
    );

    render(<SystemWeb active />);

    expect(await screen.findByText('此工作区已停用网页访问。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '去设置' })).toBeInTheDocument();
    expect(screen.queryByLabelText('网址')).not.toBeInTheDocument();
    expect(apiMock.webFetch).not.toHaveBeenCalled();
  });

  it('TestShowsNotice', async () => {
    apiMock.webFetch.mockResolvedValue({ ...pageFixture, notice: 'login_required' });

    await fetchFixture();

    expect(screen.getByText('需要真实浏览器才能完整显示此页面。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '在系统浏览器打开' })).toBeInTheDocument();
  });

  it('TestSavesPage', async () => {
    await fetchFixture();

    fireEvent.click(screen.getByRole('button', { name: '保存到工作区' }));

    await waitFor(() => {
      expect(apiMock.webSavePage).toHaveBeenCalledWith('token-1', 'org-1', 'ws-personal', {
        url: pageFixture.url,
        title: pageFixture.title,
        content: pageFixture.text,
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('web/示例页面.md');
  });

  it('TestRejectsUnsafeLink', async () => {
    await fetchFixture();

    expect(screen.getByRole('button', { name: '另一页' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '危险链接' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '危险链接' })).not.toBeInTheDocument();
    expect(screen.queryByText('危险链接')).not.toBeInTheDocument();
  });

  it('TestKeyboardFocusesAddress', async () => {
    const address = await renderReader();

    expect(address).not.toHaveFocus();
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });

    expect(address).toHaveFocus();
  });

  it('TestInactiveWindowIgnoresKeyboard', async () => {
    render(<SystemWeb active={false} />);
    const address = await screen.findByLabelText('网址');

    expect(address).not.toHaveFocus();
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });

    expect(address).not.toHaveFocus();
  });

  it('TestShowsEmptyStateBeforeFetch', async () => {
    const emptyCopy =
      '公开页面可读；需要登录或强 JavaScript 的站点会提示「需要真实浏览器」，并提供在系统浏览器打开。';
    const address = await renderReader();

    expect(screen.getByText(emptyCopy)).toBeInTheDocument();
    expect(apiMock.webFetch).not.toHaveBeenCalled();

    fireEvent.change(address, { target: { value: 'https://example.com' } });
    fireEvent.keyDown(address, { key: 'Enter' });
    await screen.findByRole('heading', { name: pageFixture.title });

    expect(screen.queryByText(emptyCopy)).not.toBeInTheDocument();
  });
});
