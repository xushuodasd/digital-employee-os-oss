import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import { builtInTraces, traceJson, type TrainingState } from './training';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-employee-training';
const app: ApiApp = {
  id: appId,
  name: '数字员工训练场',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'digital-employee',
  permissions: [],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function trainingServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${appId}/user-state`) {
      return Response.json({}, { status: 404 });
    }
    const token = request.headers.get('Authorization') ?? '';
    const stored = records.get(token) ?? { revision: 0, data: {} };
    if (request.method === 'GET') return Response.json(stored);
    const input: ApiOfficialAppUserState = await request.json();
    if (offline) return Response.json({}, { status: 503 });
    if (input.revision !== stored.revision) {
      return Response.json({ code: 'APP_STATE_CONFLICT', message: 'stale' }, { status: 409 });
    }
    const accepted = { revision: stored.revision + 1, data: input.data };
    records.set(token, accepted);
    return Response.json(accepted);
  });
  vi.stubGlobal('fetch', requests);
  return {
    requests,
    records,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

async function openSampleScenario() {
  const view = render(<App />);
  expect(await screen.findByText('还没有训练场景')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '载入示例场景' }));
  expect(await screen.findByLabelText('场景名称')).toHaveValue('示例 · 报销制度检索');
  return view;
}

function readText(file: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(file);
  });
}

beforeEach(() => signIn('trainer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('数字员工训练场', () => {
  it('replays the sample fixture, keeps edits after a save failure, and persists scenario and report', async () => {
    const backend = trainingServer();
    const view = await openSampleScenario();

    fireEvent.click(screen.getByRole('button', { name: '开始本地回放' }));
    expect(await screen.findByText('回放通过')).toBeInTheDocument();
    const resultPanel = screen.getByRole('region', { name: '回放结果' });
    expect(within(resultPanel).getByText('2/2 步一致 · 最终输出一致')).toBeInTheDocument();

    fireEvent.click(within(resultPanel).getByRole('button', { name: '导出本次复核' }));
    const [exportedFile, exportedName] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(exportedFile.type).toBe('text/markdown;charset=utf-8');
    expect(exportedName).toMatch(/^训练复核-示例 · 报销制度检索-.*\.md$/);
    const exported = await readText(exportedFile);
    expect(exported).toContain('回放方式：浏览器本地确定性夹具，未调用任何外部模型或网络服务。');
    expect(exported).toContain('- 结果：通过（2/2 步一致）');
    expect(exported).toContain('### 第 1 步 · 一致');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存场景与记录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');
    expect(screen.getByLabelText('场景名称')).toHaveValue('示例 · 报销制度检索');

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存场景与记录' }));
    expect(await screen.findByText('已保存')).toBeInTheDocument();
    const stored = backend.records.get('Bearer token-trainer');
    const saved = stored?.data as TrainingState;
    expect(saved.version).toBe(1);
    expect(saved.scenarios[0]?.name).toBe('示例 · 报销制度检索');
    expect(saved.scenarios[0]?.steps[0]).toMatchObject({ tool: 'find_files' });
    expect(saved.history).toHaveLength(1);
    expect(saved.history[0]).toMatchObject({
      outcome: 'passed',
      matchedSteps: 2,
      totalSteps: 2,
    });

    view.unmount();
    render(<App />);
    expect(await screen.findByLabelText('场景名称')).toHaveValue('示例 · 报销制度检索');
    expect(screen.getByText(/2\/2 步一致/)).toBeInTheDocument();

    act(() => signIn('colleague'));
    expect(await screen.findByText('还没有训练场景')).toBeInTheDocument();
  });

  it('shows per-step drift, recovers by adopting the actual fixture, and records both runs', async () => {
    const backend = trainingServer();
    await openSampleScenario();

    fireEvent.change(screen.getByLabelText('回放夹具'), {
      target: { value: 'builtin:1' },
    });
    fireEvent.click(screen.getByRole('button', { name: '开始本地回放' }));
    expect(await screen.findByText('回放未通过')).toBeInTheDocument();
    const resultPanel = screen.getByRole('region', { name: '回放结果' });
    expect(within(resultPanel).getByRole('alert')).toHaveTextContent('发现');
    expect(within(resultPanel).getAllByText(/archive/).length).toBeGreaterThan(0);
    expect(within(resultPanel).getAllByText(/未找到/).length).toBeGreaterThan(0);
    expect(within(resultPanel).getByText('与期望不一致')).toBeInTheDocument();
    expect(within(resultPanel).getByRole('group', { name: '第 1 步输出差异' })).toBeInTheDocument();
    expect(within(resultPanel).getByRole('group', { name: '最终输出差异' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '用实际夹具修正期望' }));
    expect(await screen.findByText('期望已按实际夹具修正，可重新回放。')).toBeInTheDocument();
    expect(screen.getByLabelText('参数 path 1')).toHaveValue('archive');

    fireEvent.click(screen.getByRole('button', { name: '开始本地回放' }));
    expect(await screen.findByText('回放通过')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存场景与记录' }));
    expect(await screen.findByText('已保存')).toBeInTheDocument();
    const stored = backend.records.get('Bearer token-trainer');
    const saved = stored?.data as TrainingState;
    expect(saved.scenarios[0]?.expectedOutput).toBe('未找到报销制度，需人工确认目录。');
    expect(saved.scenarios[0]?.steps.map((step) => step.path)).toEqual([
      'archive',
      'docs/reimbursement.md',
    ]);
    expect(saved.history.map((report) => report.outcome)).toEqual(['passed', 'failed']);
  });

  it('rejects an imported external tool, keeps the source JSON, and accepts a read/find fixture', async () => {
    trainingServer();
    await openSampleScenario();

    const textarea = screen.getByLabelText('夹具 JSON');
    const invalid = JSON.stringify({
      version: 1,
      name: '外部检索',
      calls: [
        {
          tool: 'web_search',
          arguments: { query: '制度' },
          status: 'ok',
          output: '外部结果',
        },
      ],
      finalOutput: '完成',
    });
    fireEvent.change(textarea, { target: { value: invalid } });
    fireEvent.click(screen.getByRole('button', { name: '校验并载入' }));
    expect(await screen.findByText(/只能使用 read_file 或 find_files/)).toBeInTheDocument();
    expect(screen.getByLabelText('夹具 JSON')).toHaveValue(invalid);

    fireEvent.click(screen.getByRole('button', { name: '填入偏差示例' }));
    expect(screen.getByLabelText('夹具 JSON')).toHaveValue(traceJson(builtInTraces[1]!));
    fireEvent.click(screen.getByRole('button', { name: '校验并载入' }));
    expect(await screen.findByText(/已载入本地夹具「本地夹具 · 目录改名后」/)).toBeInTheDocument();
    expect(screen.getByLabelText('回放夹具')).toHaveValue('imported');
  });
});
