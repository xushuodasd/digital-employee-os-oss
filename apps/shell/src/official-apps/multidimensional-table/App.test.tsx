import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-multidimensional-table';
const app: ApiApp = {
  id: appId,
  name: 'AI 多维表格',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'business',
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

function tableServer() {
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
    const revision = stored.revision;
    if (input.revision !== revision) {
      return Response.json({ code: 'APP_STATE_CONFLICT', message: 'stale' }, { status: 409 });
    }
    const accepted = { revision: revision + 1, data: input.data };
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

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('AI 多维表格', () => {
  it('edits typed records, derives formulas, saves grouped views, reopens them and exports safe CSV', async () => {
    const backend = tableServer();
    const first = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '载入示例记录' }));
    expect(screen.getByLabelText('事项 第 1 条记录')).toHaveValue('场地布置');
    expect(screen.getByLabelText('小计 第 1 条记录的计算结果')).toHaveTextContent('700');
    expect(screen.queryByLabelText('小计 第 1 条记录')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '进行中' }));
    expect(screen.getByRole('status', { name: '记录统计' })).toHaveTextContent('1 / 3');

    fireEvent.click(screen.getByRole('button', { name: '按状态分组' }));
    expect(screen.getByRole('heading', { name: '待开始' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '进行中' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '已完成' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('数量 第 1 条记录'), { target: { value: '4' } });
    expect(screen.getByLabelText('小计 第 1 条记录的计算结果')).toHaveTextContent('1,400');
    fireEvent.change(screen.getByLabelText('事项 第 1 条记录'), {
      target: { value: '=HYPERLINK("http://example.test")' },
    });

    fireEvent.click(screen.getByRole('button', { name: '保存表格' }));
    expect(await screen.findByText('已保存')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/csv;charset=utf-8');
    expect(name).toBe('多维表格-未命名多维表格-按状态分组.csv');
    const csv = await readBlob(file);
    expect(csv.split('\r\n')[0]).toBe('事项,状态,数量,单价,小计');
    expect(csv).toContain(`"'=HYPERLINK(""http://example.test"")",待开始,4,350,1400`);

    const saved = backend.records.get('Bearer token-writer');
    expect(saved?.revision).toBe(1);
    const data = saved!.data as {
      fields: { id: string; name: string }[];
      rows: { values: Record<string, string> }[];
    };
    const quantity = data.fields.find((field) => field.name === '数量');
    expect(quantity).toBeDefined();
    expect(data.rows[0]!.values[quantity!.id]).toBe('4');

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('数量 第 1 条记录')).toHaveValue('4');
    expect(screen.getByLabelText('小计 第 1 条记录的计算结果')).toHaveTextContent('1,400');
    expect(screen.getByRole('button', { name: '按状态分组' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('rejects invalid and circular formulas with feedback and does not persist them', async () => {
    const backend = tableServer();
    render(<App />);
    await screen.findByText('还没有记录');

    fireEvent.click(screen.getByRole('button', { name: '编辑字段 小计' }));
    const formula = screen.getByLabelText('字段公式');
    expect(formula).toHaveValue('{数量} * {单价}');

    fireEvent.change(formula, { target: { value: '{数量} +' } });
    fireEvent.click(screen.getByRole('button', { name: '保存字段' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('公式不完整');

    fireEvent.change(formula, { target: { value: '{小计} + 1' } });
    fireEvent.click(screen.getByRole('button', { name: '保存字段' }));
    expect(screen.getByRole('alert')).toHaveTextContent('循环引用');

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByText('{数量} * {单价}')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '保存表格' }));
    expect(await screen.findByText('已保存')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(2);
    expect(backend.records.get('Bearer token-writer')?.data).toMatchObject({
      version: 1,
      fields: expect.arrayContaining([
        expect.objectContaining({ name: '小计', formula: '{数量} * {单价}' }),
      ]),
    });
  });

  it('keeps edits and derived values when saving fails, then retries with the same draft', async () => {
    const backend = tableServer();
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '载入示例记录' }));
    fireEvent.change(screen.getByLabelText('数量 第 1 条记录'), { target: { value: '5' } });
    expect(screen.getByLabelText('小计 第 1 条记录的计算结果')).toHaveTextContent('1,750');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存表格' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('数量 第 1 条记录')).toHaveValue('5');
    expect(screen.getByLabelText('小计 第 1 条记录的计算结果')).toHaveTextContent('1,750');

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存表格' }));
    expect(await screen.findByText('已保存')).toBeInTheDocument();

    const saved = backend.records.get('Bearer token-writer');
    expect(saved?.revision).toBe(1);
    const data = saved?.data as {
      fields: { id: string; name: string }[];
      rows: { values: Record<string, string> }[];
    };
    const quantity = data.fields.find((field) => field.name === '数量');
    expect(data.rows[0]!.values[quantity!.id]).toBe('5');
  });

  it('keeps view tabs visible and settings behind an accessible toggle', async () => {
    tableServer();
    render(<App />);
    await screen.findByText('还没有记录');

    expect(screen.getByRole('button', { name: '全部记录' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '添加第一条记录' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: '载入示例记录' })).toBeInTheDocument();

    // Desktop CSS hides this compact-only toggle, so role queries exclude it in JSDOM.
    const toggle = screen.getByText('视图设置', { selector: 'button' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const controls = toggle.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    const settings = document.getElementById(controls!)!;
    expect(settings).toHaveAttribute('data-compact-collapsed', 'true');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(settings).not.toHaveAttribute('data-compact-collapsed');
    expect(screen.getByRole('button', { name: '全部记录' })).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(settings).toHaveAttribute('data-compact-collapsed', 'true');
  });
});
