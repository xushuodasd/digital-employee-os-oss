import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type ApiUser,
  type ApiWorkspace,
  type ApiWorkspaceAIKey,
  type ApiWorkspaceWebApp,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import SystemSettings from './SystemSettings';
import { useDesktopStore } from './desktopStore';

const apiMock = vi.hoisted(() => ({
  ensureWorkspace: vi.fn(),
  startWorkspace: vi.fn(),
  stopWorkspace: vi.fn(),
  listWorkspaceWebApps: vi.fn(),
  registerWorkspaceWebApp: vi.fn(),
  createWorkspaceWebSession: vi.fn(),
  getWorkspaceRuntimePolicy: vi.fn(),
  updateWorkspaceRuntimePolicy: vi.fn(),
  listWorkspaces: vi.fn(),
  listWorkspaceAIKeys: vi.fn(),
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

const readyWorkspace: ApiWorkspace = {
  id: 'ws-personal',
  orgId: 'org-1',
  kind: 'personal',
  desiredState: 'running',
  observedState: 'ready',
  generation: 2,
};

const webApp: ApiWorkspaceWebApp = {
  id: 'web-1',
  orgId: 'org-1',
  workspaceId: 'ws-personal',
  port: 8080,
  label: '仪表盘',
  createdBy: 'user-1',
  createdAt: '2026-12-01T00:00:00Z',
};

const defaultAIKey: ApiWorkspaceAIKey = {
  id: 'key-default',
  workspaceId: 'ws-personal',
  name: 'default',
  prefix: 'dwk_abcd1234',
  allowedModels: [],
  monthlyTokenLimit: 0,
  tokensUsed: 0,
  status: 'active',
  createdAt: '2026-12-01T00:00:00Z',
};

const networkCapabilities = {
  networkStatus: 'applied',
  networkModes: ['deployment', 'private', 'disabled'],
} as const;

async function openContainerPage() {
  render(<SystemSettings />);
  fireEvent.click(screen.getByRole('button', { name: '个人工作区' }));
  const page = screen.getByRole('region', { name: '工作区设置' });
  await within(page).findByText('运行中');
  return page;
}

beforeEach(() => {
  useDesktopStore.setState({
    workspaceId: 'internal',
    notifyEnabled: true,
    dndEnabled: false,
    reducedMotion: false,
  });
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user,
  });
  apiMock.ensureWorkspace.mockReset();
  apiMock.startWorkspace.mockReset();
  apiMock.stopWorkspace.mockReset();
  apiMock.listWorkspaceWebApps.mockReset();
  apiMock.registerWorkspaceWebApp.mockReset();
  apiMock.createWorkspaceWebSession.mockReset();
  apiMock.getWorkspaceRuntimePolicy.mockReset();
  apiMock.updateWorkspaceRuntimePolicy.mockReset();
  apiMock.listWorkspaces.mockReset();
  apiMock.listWorkspaceAIKeys.mockReset();
  apiMock.ensureWorkspace.mockResolvedValue(readyWorkspace);
  apiMock.listWorkspaceWebApps.mockResolvedValue({ items: [] });
  apiMock.listWorkspaceAIKeys.mockResolvedValue({ items: [defaultAIKey] });
  apiMock.getWorkspaceRuntimePolicy.mockResolvedValue({
    ...networkCapabilities,
    idleTimeoutSeconds: null,
    networkMode: 'deployment',
    revision: 4,
    canManage: true,
    idleAvailable: true,
  });
  apiMock.registerWorkspaceWebApp.mockResolvedValue(webApp);
  apiMock.createWorkspaceWebSession.mockResolvedValue({
    entryUrl: 'http://ws-test.localhost/',
    origin: 'http://ws-test.localhost',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (navigator as { clipboard?: Clipboard }).clipboard;
});

describe('SystemSettings container page', () => {
  it('saves the personal idle threshold with the read revision', async () => {
    apiMock.updateWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: 120,
      networkMode: 'deployment',
      revision: 5,
      canManage: true,
      idleAvailable: true,
    });
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    fireEvent.click(await within(policy).findByRole('checkbox', { name: '自动停止空闲工作区' }));
    fireEvent.change(within(policy).getByLabelText('空闲秒数'), { target: { value: '120' } });
    fireEvent.click(within(policy).getByRole('button', { name: '保存策略' }));
    await waitFor(() => {
      expect(apiMock.updateWorkspaceRuntimePolicy).toHaveBeenCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        { idleTimeoutSeconds: 120, networkMode: 'deployment', revision: 4 },
        expect.any(AbortSignal),
      );
    });
    expect(await within(policy).findByText('已保存运行策略')).toBeInTheDocument();
  });

  it('keeps the draft across a revision conflict and reloads before retrying', async () => {
    apiMock.updateWorkspaceRuntimePolicy.mockRejectedValueOnce(
      new ApiError(409, 'WORKSPACE_RUNTIME_POLICY_CONFLICT', 'stale revision'),
    );
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    fireEvent.click(await within(policy).findByRole('checkbox', { name: '自动停止空闲工作区' }));
    fireEvent.change(within(policy).getByLabelText('空闲秒数'), { target: { value: '120' } });
    fireEvent.click(within(policy).getByRole('button', { name: '保存策略' }));
    expect(await within(policy).findByRole('alert')).toHaveTextContent('其他会话更新');
    expect(within(policy).getByLabelText('空闲秒数')).toHaveValue('120');
    expect(within(policy).getByRole('button', { name: '保存策略' })).toBeDisabled();
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValueOnce({
      ...networkCapabilities,
      idleTimeoutSeconds: 90,
      networkMode: 'deployment',
      revision: 5,
      canManage: true,
      idleAvailable: true,
    });
    fireEvent.click(within(policy).getByRole('button', { name: '重新读取' }));
    expect(await within(policy).findByLabelText('空闲秒数')).toHaveValue('120');
    expect(within(policy).getByRole('button', { name: '保存策略' })).toBeEnabled();
  });

  it('shows a pending restriction and retries the saved network policy revision', async () => {
    const next = {
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'disabled',
      revision: 5,
      canManage: true,
      idleAvailable: true,
    };
    apiMock.updateWorkspaceRuntimePolicy
      .mockResolvedValueOnce({ ...next, networkStatus: 'pending' })
      .mockResolvedValueOnce(next);
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    fireEvent.change(await within(policy).findByLabelText('网络访问'), {
      target: { value: 'disabled' },
    });
    fireEvent.click(within(policy).getByRole('button', { name: '保存策略' }));
    expect(await within(policy).findByText(/网络策略待生效/)).toBeVisible();
    expect(within(policy).queryByText('已保存运行策略')).not.toBeInTheDocument();
    fireEvent.click(within(policy).getByRole('button', { name: '重试应用网络策略' }));
    expect(await within(policy).findByText('已保存运行策略')).toBeVisible();
    expect(apiMock.updateWorkspaceRuntimePolicy).toHaveBeenLastCalledWith(
      'token-1',
      'org-1',
      'ws-personal',
      { idleTimeoutSeconds: null, networkMode: 'disabled', revision: 5 },
      expect.any(AbortSignal),
    );
  });

  it('shows the runtime state once with start, stop and the workspace facts', async () => {
    const page = await openContainerPage();

    expect(within(page).getAllByText('运行中')).toHaveLength(1);
    expect(within(page).getByRole('button', { name: '启动' })).toBeEnabled();
    expect(within(page).getByRole('button', { name: '停止' })).toBeEnabled();
    expect(within(page).getByText('/workspace（持久卷）')).toBeInTheDocument();
    expect(within(page).getByText('256 MiB')).toBeInTheDocument();
    expect(within(page).getByText('32 MiB')).toBeInTheDocument();
    expect(within(page).getByText(/关闭实例，卷内文件保留/)).toBeInTheDocument();
  });

  it('keeps container actions disabled while the state is loading', () => {
    apiMock.ensureWorkspace.mockReturnValue(new Promise(() => {}));

    render(<SystemSettings />);
    fireEvent.click(screen.getByRole('button', { name: '个人工作区' }));
    const page = screen.getByRole('region', { name: '工作区设置' });

    expect(within(page).getByText('读取中…')).toBeInTheDocument();
    expect(within(page).getByRole('button', { name: '启动' })).toBeDisabled();
    expect(within(page).getByRole('button', { name: '停止' })).toBeDisabled();
  });

  it('keeps the Web 应用 fields, empty state and list in one section', async () => {
    apiMock.listWorkspaceWebApps.mockResolvedValue({ items: [webApp] });

    const page = await openContainerPage();
    const web = within(page).getByRole('region', { name: 'Web 应用' });

    expect(within(web).getByLabelText('容器端口')).toBeInTheDocument();
    expect(within(web).getByLabelText('应用名称')).toBeInTheDocument();
    expect(await within(web).findByText('仪表盘')).toBeInTheDocument();
    expect(within(web).getByText(/端口 8080/)).toBeInTheDocument();
  });

  it('keeps the Web 应用 empty state inside that section', async () => {
    const page = await openContainerPage();
    const web = within(page).getByRole('region', { name: 'Web 应用' });

    expect(within(web).getByText(/还没有登记端口/)).toBeInTheDocument();
  });

  it('registers a named port from the Web 应用 form and refreshes the list', async () => {
    apiMock.listWorkspaceWebApps
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [webApp] });

    const page = await openContainerPage();
    const web = within(page).getByRole('region', { name: 'Web 应用' });
    fireEvent.change(within(web).getByLabelText('容器端口'), { target: { value: '8080' } });
    fireEvent.change(within(web).getByLabelText('应用名称'), { target: { value: '仪表盘' } });
    fireEvent.submit(within(web).getByRole('form', { name: '登记 Web 应用' }));

    await waitFor(() =>
      expect(apiMock.registerWorkspaceWebApp).toHaveBeenCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        8080,
        '仪表盘',
      ),
    );
    expect(await within(web).findByText('仪表盘')).toBeInTheDocument();
    expect(within(web).getByText(/端口 8080/)).toBeInTheDocument();
  });

  it('keeps invalid port errors and skips the register request', async () => {
    const page = await openContainerPage();
    const web = within(page).getByRole('region', { name: 'Web 应用' });
    fireEvent.change(within(web).getByLabelText('容器端口'), { target: { value: '80' } });
    fireEvent.submit(within(web).getByRole('form', { name: '登记 Web 应用' }));

    expect(await within(web).findByText('端口需在 1024-65535 之间')).toBeInTheDocument();
    expect(apiMock.registerWorkspaceWebApp).not.toHaveBeenCalled();
  });

  it('opens a registered Web 应用 through the existing session flow', async () => {
    apiMock.listWorkspaceWebApps.mockResolvedValue({ items: [webApp] });
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(null);

    const page = await openContainerPage();
    const web = within(page).getByRole('region', { name: 'Web 应用' });
    fireEvent.click(await within(web).findByRole('button', { name: '打开' }));

    await waitFor(() =>
      expect(apiMock.createWorkspaceWebSession).toHaveBeenCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        8080,
      ),
    );
    expect(openWindow).toHaveBeenCalled();
  });

  it('keeps the container page unavailable outside a personal workspace', () => {
    useDesktopStore.setState({ workspaceId: 'team' });

    render(<SystemSettings />);

    expect(screen.queryByRole('button', { name: '个人工作区' })).not.toBeInTheDocument();
  });

  it('saves the web access switch with the current policy fields', async () => {
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'deployment',
      revision: 4,
      canManage: true,
      idleAvailable: true,
      webAccessEnabled: true,
      webAccessAvailable: true,
    });
    apiMock.updateWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'deployment',
      revision: 5,
      canManage: true,
      idleAvailable: true,
      webAccessEnabled: false,
      webAccessAvailable: true,
    });
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    const checkbox = await within(policy).findByRole('checkbox', { name: '允许网页访问' });
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
    fireEvent.click(within(policy).getByRole('button', { name: '保存策略' }));
    await waitFor(() => {
      expect(apiMock.updateWorkspaceRuntimePolicy).toHaveBeenCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        {
          idleTimeoutSeconds: null,
          networkMode: 'deployment',
          revision: 4,
          webAccessEnabled: false,
        },
        expect.any(AbortSignal),
      );
    });
    expect(await within(policy).findByText('已保存运行策略')).toBeInTheDocument();
  });

  it('disables the web access switch when the deployment does not support it', async () => {
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'deployment',
      revision: 4,
      canManage: true,
      idleAvailable: true,
      // 历史值为 true，但部署不可用时开关必须显示为未勾选并禁用。
      webAccessEnabled: true,
      webAccessAvailable: false,
    });
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    const checkbox = await within(policy).findByRole('checkbox', { name: '允许网页访问' });
    expect(checkbox).toBeDisabled();
    expect(checkbox).not.toBeChecked();
    expect(within(policy).getByText('部署未开放网页访问。')).toBeVisible();
  });

  it('preserves the idle timeout and network mode on a web-only save', async () => {
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: 60,
      networkMode: 'private',
      revision: 4,
      canManage: true,
      idleAvailable: true,
      webAccessEnabled: true,
      webAccessAvailable: true,
    });
    apiMock.updateWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: 60,
      networkMode: 'private',
      revision: 5,
      canManage: true,
      idleAvailable: true,
      webAccessEnabled: false,
      webAccessAvailable: true,
    });
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    fireEvent.click(await within(policy).findByRole('checkbox', { name: '允许网页访问' }));
    fireEvent.click(within(policy).getByRole('button', { name: '保存策略' }));
    await waitFor(() => {
      expect(apiMock.updateWorkspaceRuntimePolicy).toHaveBeenCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        { idleTimeoutSeconds: 60, networkMode: 'private', revision: 4, webAccessEnabled: false },
        expect.any(AbortSignal),
      );
    });
  });

  it('saves the AI engine switch with the current policy fields', async () => {
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'deployment',
      revision: 4,
      canManage: true,
      idleAvailable: true,
      aiEngineAvailable: true,
    });
    apiMock.updateWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'deployment',
      revision: 5,
      canManage: true,
      idleAvailable: true,
      aiEngineAvailable: true,
      aiEngineEnabled: true,
    });
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    const checkbox = await within(policy).findByRole('checkbox', { name: 'AI 引擎' });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    fireEvent.click(within(policy).getByRole('button', { name: '保存策略' }));
    await waitFor(() => {
      expect(apiMock.updateWorkspaceRuntimePolicy).toHaveBeenCalledWith(
        'token-1',
        'org-1',
        'ws-personal',
        {
          idleTimeoutSeconds: null,
          networkMode: 'deployment',
          revision: 4,
          aiEngineEnabled: true,
        },
        expect.any(AbortSignal),
      );
    });
    expect(await within(policy).findByText('已保存运行策略')).toBeInTheDocument();
  });

  it('disables the AI engine switch when the deployment does not support it', async () => {
    apiMock.getWorkspaceRuntimePolicy.mockResolvedValue({
      ...networkCapabilities,
      idleTimeoutSeconds: null,
      networkMode: 'deployment',
      revision: 4,
      canManage: true,
      idleAvailable: true,
      // 历史值为 true，但部署不可用时开关必须显示为未勾选并禁用。
      aiEngineEnabled: true,
      aiEngineAvailable: false,
    });
    const page = await openContainerPage();
    const policy = within(page).getByRole('region', { name: '运行策略' });
    const checkbox = await within(policy).findByRole('checkbox', { name: 'AI 引擎' });
    expect(checkbox).toBeDisabled();
    expect(checkbox).not.toBeChecked();
    expect(within(policy).getByText('当前部署未启用按工作区 AI 引擎')).toBeVisible();
  });

  it('switches to the selected team policy and honors read-only membership', async () => {
    useDesktopStore.setState({ workspaceId: 'team' });
    apiMock.listWorkspaces.mockResolvedValue({
      items: [
        readyWorkspace,
        { ...readyWorkspace, id: 'team-one', kind: 'team' },
        { ...readyWorkspace, id: 'team-two', kind: 'team' },
      ],
    });
    apiMock.getWorkspaceRuntimePolicy.mockImplementation((_token, _orgId, workspaceId) =>
      Promise.resolve({
        ...networkCapabilities,
        idleTimeoutSeconds: workspaceId === 'team-one' ? 60 : 120,
        networkMode: 'deployment',
        revision: 7,
        canManage: workspaceId === 'team-one',
        idleAvailable: true,
      }),
    );
    render(<SystemSettings />);
    fireEvent.click(screen.getByRole('button', { name: '团队工作区' }));
    const panel = screen.getByRole('region', { name: '团队工作区策略' });
    expect(await within(panel).findByLabelText('空闲秒数')).toHaveValue('60');
    fireEvent.change(within(panel).getByLabelText('团队工作区'), { target: { value: 'team-two' } });
    expect(await within(panel).findByLabelText('空闲秒数')).toHaveValue('120');
    expect(within(panel).getByLabelText('空闲秒数')).toBeDisabled();
    expect(within(panel).queryByRole('button', { name: '保存策略' })).not.toBeInTheDocument();
    expect(apiMock.ensureWorkspace).not.toHaveBeenCalled();
  });

  it('toggles desktop notifications and do not disturb', () => {
    render(<SystemSettings />);
    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    const page = screen.getByRole('region', { name: '通知设置' });

    const desktop = within(page).getByRole('switch', { name: '桌面通知' });
    expect(desktop).toBeChecked();
    fireEvent.click(desktop);
    expect(useDesktopStore.getState().notifyEnabled).toBe(false);

    const dnd = within(page).getByRole('switch', { name: '免打扰' });
    expect(dnd).not.toBeChecked();
    fireEvent.click(dnd);
    expect(useDesktopStore.getState().dndEnabled).toBe(true);
  });

  it('toggles reduced motion from the accessibility page', () => {
    render(<SystemSettings />);
    fireEvent.click(screen.getByRole('button', { name: '无障碍' }));
    const page = screen.getByRole('region', { name: '无障碍设置' });

    const reduced = within(page).getByRole('switch', { name: '减少动态效果' });
    expect(reduced).not.toBeChecked();
    fireEvent.click(reduced);
    expect(useDesktopStore.getState().reducedMotion).toBe(true);
    expect(reduced).toBeChecked();
  });

  it('shows build information and copies diagnostics without the session token', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<SystemSettings />);
    fireEvent.click(screen.getByRole('button', { name: '关于与诊断' }));
    const page = screen.getByRole('region', { name: '关于与诊断' });

    expect(within(page).getByText('七曜数字员工 OS')).toBeInTheDocument();
    expect(within(page).getByText('构建提交')).toBeInTheDocument();
    fireEvent.click(within(page).getByRole('button', { name: '复制诊断信息' }));

    expect(await within(page).findByText('已复制诊断信息')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledTimes(1);
    const text = String(writeText.mock.calls[0]?.[0] ?? '');
    expect(text).toContain('七曜数字员工 OS');
    expect(text).toContain('构建提交');
    expect(text).not.toContain('token-1');
  });

  it('reports a clipboard failure instead of claiming a copy', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });

    render(<SystemSettings />);
    fireEvent.click(screen.getByRole('button', { name: '关于与诊断' }));
    const page = screen.getByRole('region', { name: '关于与诊断' });
    fireEvent.click(within(page).getByRole('button', { name: '复制诊断信息' }));

    expect(await within(page).findByText('复制失败，请手动选择文本')).toBeInTheDocument();
  });

  it('shows the default AI key status and a link to the key management page', async () => {
    const page = await openContainerPage();
    const ai = within(page).getByRole('region', { name: 'AI 接入' });

    expect(await within(ai).findByText('dwk_abcd1234')).toBeInTheDocument();
    expect(within(ai).getByText('可用')).toBeInTheDocument();
    expect(within(ai).getByText(/交互式工作区需重启后生效/)).toBeInTheDocument();
    expect(within(ai).getByRole('link', { name: '管理密钥' })).toHaveAttribute(
      'href',
      '/console/api-keys',
    );
    expect(apiMock.listWorkspaceAIKeys).toHaveBeenCalledWith('token-1', 'org-1', 'ws-personal');
  });

  it('hides the AI key actions when the deployment has no AI access', async () => {
    apiMock.listWorkspaceAIKeys.mockRejectedValue(
      new ApiError(503, 'AI_KEYS_UNAVAILABLE', 'unavailable'),
    );

    const page = await openContainerPage();
    const ai = within(page).getByRole('region', { name: 'AI 接入' });

    expect(await within(ai).findByText('部署未开启 AI 接入')).toBeVisible();
    expect(within(ai).queryByRole('link', { name: '管理密钥' })).not.toBeInTheDocument();
  });
});
