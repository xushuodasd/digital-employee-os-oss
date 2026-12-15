import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiWorkspace } from '../api/client';
import { ConsoleOsSystem } from './PortalConsole';

const token = 'test-token';
const orgId = 'org-1';
const workspacesPath = `/v1/orgs/${orgId}/workspaces`;

const personalWorkspace: ApiWorkspace = {
  id: 'ws-personal',
  orgId,
  kind: 'personal',
  desiredState: 'running',
  observedState: 'ready',
  generation: 1,
};

function mockWorkspaces(body: { items: ApiWorkspace[]; runtimeConfigured?: boolean }) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET' && url === workspacesPath) {
      return Response.json(body);
    }
    throw new Error(`unexpected request ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ConsoleOsSystem', () => {
  it('shows a neutral not-enabled state instead of the broken personal container', async () => {
    mockWorkspaces({
      items: [
        {
          ...personalWorkspace,
          observedState: 'error',
          lastError: 'node agent is not configured',
        },
      ],
      runtimeConfigured: false,
    });

    render(<ConsoleOsSystem token={token} orgId={orgId} />);

    expect(await screen.findByText('工作区未启用')).toBeInTheDocument();
    expect(screen.getByText('管理员尚未配置工作区节点')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '系统容器' })).toBeInTheDocument();
    expect(screen.queryByText('容器总数')).not.toBeInTheDocument();
    expect(screen.queryByText('运行中')).not.toBeInTheDocument();
    expect(screen.queryByText('异常')).not.toBeInTheDocument();
    expect(screen.queryByText(/node agent is not configured/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '启动' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停止' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '启动个人容器' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /进入七曜 OS/ })).not.toBeInTheDocument();
  });

  it('keeps the existing rendering when runtimeConfigured is absent', async () => {
    mockWorkspaces({ items: [personalWorkspace] });

    render(<ConsoleOsSystem token={token} orgId={orgId} />);

    expect(await screen.findByText('个人容器')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /进入七曜 OS/ })).toBeInTheDocument();
    expect(screen.queryByText('工作区未启用')).not.toBeInTheDocument();
  });
});
