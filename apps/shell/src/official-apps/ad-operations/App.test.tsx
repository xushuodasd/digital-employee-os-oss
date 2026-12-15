import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-ad-operations';
const app: ApiApp = {
  id: appId,
  name: '电商投流数字员工',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'marketing',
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

const source = `日期,计划,素材,费用,展示,点击,订单,收入
2026-11-17,外套计划,短视频A,1000.00,40000,800,40,4000.00
2026-11-18,杯具计划,图文B,500.00,20000,200,10,1000.00
2026-11-24,外套计划,短视频A,1500.00,60000,1500,60,9000.00
2026-11-25,杯具计划,图文B,600.00,30000,300,0,0.00`;

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function adServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  let conflict = false;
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
    if (conflict) {
      conflict = false;
      records.set(token, {
        revision: stored.revision + 1,
        data: { ...input.data, title: '另一窗口的复盘' },
      });
    }
    const revision = records.get(token)?.revision ?? 0;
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
    bumpNextWrite: () => (conflict = true),
  };
}

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function importData(value = source) {
  await screen.findByLabelText('投放数据（CSV 或 TSV）');
  enter('投放数据（CSV 或 TSV）', value);
  fireEvent.click(screen.getByRole('button', { name: '应用导入' }));
}

async function blobText(blob: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

beforeEach(() => signIn('operator'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('电商投流数字员工', () => {
  it('imports pasted data and compares exact spend, revenue and guarded ratios', async () => {
    adServer();
    render(<App />);
    await importData();

    expect(await screen.findByText(/已导入 4 条明细/)).toBeInTheDocument();
    expect(screen.getByLabelText('当前窗口开始')).toHaveValue('2026-11-19');
    expect(screen.getByLabelText('当前窗口结束')).toHaveValue('2026-11-25');
    expect(screen.getByLabelText('对比窗口开始')).toHaveValue('2026-11-12');
    expect(screen.getByLabelText('对比窗口结束')).toHaveValue('2026-11-18');

    const kpis = screen.getByLabelText('关键指标');
    expect(within(kpis).getByText('¥2,100.00')).toBeInTheDocument();
    expect(within(kpis).getByText(/对比 ¥1,500.00/)).toBeInTheDocument();
    expect(within(kpis).getByText('4.29x')).toBeInTheDocument();
    expect(within(kpis).getByText('2.00%')).toBeInTheDocument();

    const explanation = screen.getByRole('group', { name: '变化解读' });
    expect(explanation).toHaveTextContent('费用较对比期增加 ¥600.00');
    expect(explanation).toHaveTextContent('「外套计划」+¥500.00');
    expect(explanation).toHaveTextContent('「杯具计划」-¥1,000.00');
  });

  it('keeps the previous data and the raw source when an import row is invalid', async () => {
    const backend = adServer();
    render(<App />);
    await importData();
    const textarea = screen.getByLabelText('投放数据（CSV 或 TSV）');
    const invalid = `日期,计划,素材,费用,展示,点击,订单,收入
2026-11-26,测试计划,测试素材,12.345,100,10,1,20`;
    fireEvent.change(textarea, { target: { value: invalid } });
    fireEvent.click(screen.getByRole('button', { name: '应用导入' }));

    expect(await screen.findByText(/第 2 行/)).toBeInTheDocument();
    expect(screen.getByText(/费用须为/)).toBeInTheDocument();
    expect(textarea).toHaveValue(invalid);
    expect(within(screen.getByLabelText('关键指标')).getByText('¥2,100.00')).toBeInTheDocument();

    const write = vi.spyOn(api, 'saveOfficialAppState');
    fireEvent.click(screen.getByRole('button', { name: '保存复盘' }));
    expect(await screen.findByText(/数据源已修改但尚未应用导入/)).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    expect(backend.records.get('Bearer token-operator')).toBeUndefined();
  });

  it('projects a planned cut, adds a review item, saves and exports an escaped report', async () => {
    const backend = adServer();
    const write = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await importData();

    enter('复盘名称', '复盘 <script>alert(1)</script>');
    fireEvent.change(screen.getByLabelText('试算计划'), { target: { value: '外套计划' } });
    fireEvent.change(screen.getByLabelText('调整方式'), { target: { value: 'amount' } });
    enter('调整数值（元）', '-300');
    enter('调整说明', '压缩预算');
    fireEvent.click(screen.getByRole('button', { name: '添加试算' }));

    const projection = screen.getByRole('group', { name: '试算结果' });
    expect(within(projection).getAllByText('¥1,800.00').length).toBeGreaterThan(0);
    expect(within(projection).getAllByText('¥7,200.00').length).toBeGreaterThan(0);
    expect(within(projection).getAllByText('48').length).toBeGreaterThan(0);
    expect(within(projection).getByText('4.00x')).toBeInTheDocument();

    expect(screen.getByText(/当前窗口费用 ¥600\.00，订单 0/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加入待办：「杯具计划」有费用无成交' }));
    expect(await screen.findByText(/待处理 1 项/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存复盘' }));
    expect(await screen.findByText('复盘已保存')).toBeInTheDocument();
    expect(write.mock.calls.map((call) => call[3].revision)).toEqual([0]);

    const stored = backend.records.get('Bearer token-operator');
    expect(stored?.data).toMatchObject({
      version: 1,
      title: '复盘 <script>alert(1)</script>',
      sourceText: source,
      edits: [
        {
          campaign: '外套计划',
          mode: 'amount',
          amountCents: -30_000,
          percentBasisPoints: 0,
          note: '压缩预算',
        },
      ],
      reviews: [
        {
          title: '「杯具计划」有费用无成交',
          owner: '我',
          status: 'pending',
          origin: 'auto',
        },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: '导出 HTML 报告' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toMatch(/^投流复盘-.*\.html$/);
    expect(name).not.toContain('<');
    const html = await blobText(file);
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('复盘 <script>alert(1)</script>');
    expect(document.body.textContent).toContain('¥1,800.00');
    expect(document.body.textContent).toContain('「杯具计划」有费用无成交');
    expect(document.body.textContent).toContain('压缩预算');
    expect(document.body.textContent).toContain('原始数据');
  });

  it('keeps edits after a save failure and reopens the latest revision after a conflict', async () => {
    const backend = adServer();
    const write = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await importData();

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存复盘' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('投放数据（CSV 或 TSV）')).toHaveValue(source);
    expect(within(screen.getByLabelText('关键指标')).getByText('¥2,100.00')).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存复盘' }));
    expect(await screen.findByText('复盘已保存')).toBeInTheDocument();

    backend.bumpNextWrite();
    enter('复盘名称', '冲突后的复盘');
    fireEvent.click(screen.getByRole('button', { name: '保存复盘' }));
    expect(await screen.findByText(/其他窗口已保存新版本/)).toBeInTheDocument();
    expect(screen.getByLabelText('复盘名称')).toHaveValue('冲突后的复盘');
    expect(screen.getByRole('button', { name: '保存复盘' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前编辑已保留。')).toBeInTheDocument();
    expect(screen.getByLabelText('复盘名称')).toHaveValue('冲突后的复盘');

    fireEvent.click(screen.getByRole('button', { name: '保存复盘' }));
    expect(await screen.findByText('复盘已保存')).toBeInTheDocument();
    expect(write.mock.calls.map((call) => call[3].revision)).toEqual([0, 0, 1, 2]);
  });
});
