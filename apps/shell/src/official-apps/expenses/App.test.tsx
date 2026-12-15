import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-expenses';
const app: ApiApp = {
  id: appId,
  name: '发票报销工具',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'internal',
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

type SavedBook = {
  claims: Array<{ status: string; approvedBy?: string; reimbursementRef?: string }>;
  actions: Array<{ action: string; actor: string }>;
};

function signIn(id: string, displayName: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: {
      id,
      orgId: 'studio',
      email: `${id}@example.test`,
      displayName,
      roles: ['member'],
    },
    apps: [app],
  });
}

function expenseServer() {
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
    records,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

async function blobText(blob: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

const twoRowCsv = [
  '日期,商户,发票号,类别,金额,事由',
  '2026-11-02,示例宾馆（合成）,DEMO-20261102-01,住宿,680.00,项目驻场住宿',
  '2026-11-03,示例交通（合成）,DEMO-20261103-02,交通,42.50,现场往返地铁',
].join('\n');

async function importCsv(csv: string) {
  const input = await screen.findByLabelText('粘贴票据 CSV 或文本');
  fireEvent.change(input, { target: { value: csv } });
  fireEvent.click(screen.getByRole('button', { name: '导入票据' }));
}

function makeClaim(positionCount: number, title: string) {
  for (let position = 1; position <= positionCount; position += 1) {
    fireEvent.click(screen.getByLabelText(`选择票据 ${position}`));
  }
  fireEvent.change(screen.getByLabelText('分组名称'), { target: { value: title } });
  fireEvent.click(screen.getByRole('button', { name: /建立报销分组/ }));
}

beforeEach(() => signIn('linqing', '林青'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('发票报销工具', () => {
  it('groups imported tickets, records local approval, saves, exports and reopens the record', async () => {
    const backend = expenseServer();
    const view = render(<App />);
    await importCsv(twoRowCsv);
    expect(await screen.findByText('已导入 2 条票据，原文已保留')).toBeInTheDocument();

    makeClaim(2, '十一月上海出差');
    const claim = await screen.findByRole('region', { name: '十一月上海出差' });
    expect(within(claim).getByText('¥722.50')).toBeInTheDocument();

    fireEvent.click(within(claim).getByRole('button', { name: '提交审批' }));
    fireEvent.click(within(claim).getByRole('button', { name: '本地审批通过' }));
    expect(within(claim).getByRole('alert')).toHaveTextContent('请先勾选确认');
    fireEvent.click(within(claim).getByLabelText('我已核对票据原文与金额'));
    fireEvent.click(within(claim).getByRole('button', { name: '本地审批通过' }));

    const reference = await within(claim).findByLabelText('本地报销凭证号（仅登记）');
    fireEvent.click(within(claim).getByRole('button', { name: '登记本地报销' }));
    expect(within(claim).getByRole('alert')).toHaveTextContent('请填写本地报销凭证号');
    fireEvent.change(reference, { target: { value: 'BX-2026-011' } });
    fireEvent.click(within(claim).getByRole('button', { name: '登记本地报销' }));
    expect(await within(claim).findByText(/本地报销已登记：BX-2026-011/)).toBeInTheDocument();
    expect(within(claim).getAllByText('林青').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
    expect(await screen.findByText('报销记录已保存')).toBeInTheDocument();

    const stored = backend.records.get('Bearer token-linqing')?.data as SavedBook | undefined;
    expect(stored?.claims[0]).toMatchObject({
      status: 'reimbursed',
      approvedBy: '林青',
      reimbursementRef: 'BX-2026-011',
    });
    expect(stored?.actions.map((action) => action.action)).toEqual([
      'submit',
      'approve',
      'reimburse',
    ]);
    expect(stored?.actions.every((action) => action.actor === '林青')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '导出记录' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toMatch(/^报销记录-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = await blobText(file);
    expect(csv).toContain('本地审批人');
    expect(csv).toContain('722.50');
    expect(csv).toContain('BX-2026-011');
    expect(csv).toContain('林青');

    view.unmount();
    render(<App />);
    expect(await screen.findByText(/本地报销已登记：BX-2026-011/)).toBeInTheDocument();
  });

  it('refuses submission while a duplicate remains and recovers after removing it', async () => {
    expenseServer();
    render(<App />);
    await importCsv(
      [
        '日期,商户,发票号,类别,金额,事由',
        '2026-11-02,示例甲,FP-1,交通,10.00,',
        '2026-11-02,示例乙,FP-1,交通,20.00,',
      ].join('\n'),
    );
    expect(await screen.findByText(/有 2 条票据被标记为疑似重复/)).toBeInTheDocument();

    makeClaim(2, '重复票据核对');
    const claim = await screen.findByRole('region', { name: '重复票据核对' });
    fireEvent.click(within(claim).getByRole('button', { name: '提交审批' }));
    expect(within(claim).getByRole('alert')).toHaveTextContent('疑似重复票据');

    fireEvent.click(within(claim).getByRole('button', { name: '移出票据 2' }));
    fireEvent.click(screen.getByLabelText('删除票据 2'));
    fireEvent.click(within(claim).getByRole('button', { name: '提交审批' }));
    expect(await within(claim).findByRole('button', { name: '本地审批通过' })).toBeInTheDocument();
  });

  it('keeps imported and grouped edits after a save error and saves on retry', async () => {
    const backend = expenseServer();
    render(<App />);
    await importCsv(['日期,商户,金额', '2026-11-06,示例打印店,88.00'].join('\n'));
    await screen.findByText('已导入 1 条票据，原文已保留');
    makeClaim(1, '离线保存测试');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '离线保存测试' })).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
    expect(await screen.findByText('报销记录已保存')).toBeInTheDocument();
    const stored = backend.records.get('Bearer token-linqing')?.data as SavedBook | undefined;
    expect(stored?.claims).toHaveLength(1);
  });
});
