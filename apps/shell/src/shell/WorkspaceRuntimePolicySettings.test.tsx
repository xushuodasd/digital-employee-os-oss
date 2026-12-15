import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import WorkspaceRuntimePolicySettings, {
  TeamWorkspaceRuntimePolicySettings,
} from './WorkspaceRuntimePolicySettings';

const apiMock = vi.hoisted(() => ({
  getWorkspaceRuntimePolicy: vi.fn(),
  updateWorkspaceRuntimePolicy: vi.fn(),
  listWorkspaces: vi.fn(),
}));

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, api: apiMock };
});

const policy = {
  idleTimeoutSeconds: null,
  networkMode: 'deployment',
  revision: 1,
  webAccessEnabled: true,
  aiEngineEnabled: false,
  canManage: true,
  idleAvailable: true,
  webAccessAvailable: true,
  aiEngineAvailable: true,
  networkStatus: 'applied',
  networkModes: ['deployment'],
} as const;

beforeEach(() => {
  apiMock.getWorkspaceRuntimePolicy.mockReset();
  apiMock.getWorkspaceRuntimePolicy.mockResolvedValue(policy);
  apiMock.updateWorkspaceRuntimePolicy.mockReset();
  apiMock.listWorkspaces.mockReset();
  apiMock.listWorkspaces.mockResolvedValue({
    items: [
      {
        id: 'ws-team',
        orgId: 'org-1',
        kind: 'team',
        desiredState: 'running',
        observedState: 'ready',
        generation: 1,
      },
    ],
  });
});

it('offers the AI engine switch for a personal workspace', async () => {
  render(<WorkspaceRuntimePolicySettings token="token" orgId="org-1" workspaceId="ws-personal" />);

  expect(await screen.findByRole('checkbox', { name: 'AI 引擎' })).not.toBeChecked();
  expect(screen.getByText('为当前工作区启用按工作区隔离的 AI 引擎。')).toBeInTheDocument();
});

it('hides the AI engine switch for team workspaces', async () => {
  render(<TeamWorkspaceRuntimePolicySettings token="token" orgId="org-1" />);

  expect(await screen.findByRole('checkbox', { name: '允许网页访问' })).toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: 'AI 引擎' })).not.toBeInTheDocument();
  expect(screen.queryByText('为当前工作区启用按工作区隔离的 AI 引擎。')).not.toBeInTheDocument();
});
