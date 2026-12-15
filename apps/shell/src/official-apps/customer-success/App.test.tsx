import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-customer-success';
const app: ApiApp = {
  id: appId,
  name: '增值服务员工',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'customer-service',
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

function workspaceServer() {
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
      records.set(token, { revision: stored.revision + 1, data: stored.data });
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

function readBlob(blob: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

async function loadSample() {
  expect(
    await screen.findByRole('heading', { name: '还没有服务目录和客户案例' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '载入示例数据' }));
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('增值服务员工', () => {
  it('turns incomplete case facts into traceable advice and exports the recommendation', async () => {
    workspaceServer();
    render(<App />);
    await loadSample();

    expect(screen.getByRole('note')).toHaveTextContent('示例数据（虚构）');
    expect(
      screen.getByText('信息还不完整，补齐并核实依据后可判断「数据迁移与初始化」是否可办理。'),
    ).toBeInTheDocument();
    const advicePanel = screen.getByRole('region', { name: '办理建议' });
    expect(within(advicePanel).getByText('出处：交付手册 · 3.1')).toBeInTheDocument();
    expect(
      within(advicePanel).getByText('案例证据：CRM 合同 HT-2026-018，有效期至 2027-06-30'),
    ).toBeInTheDocument();
    expect(within(advicePanel).getByText(/提交迁移评估表/)).toBeInTheDocument();
    expect(within(advicePanel).getAllByText('未核实').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('radio', { name: '符合：客户侧已指定迁移对接人' }));
    expect(
      within(advicePanel).getByText('标注为符合，但未填写证据，按未核实处理。'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('证据：客户侧已指定迁移对接人'), {
      target: { value: '客户邮件确认由信息中心王工对接' },
    });
    expect(screen.getByText('符合条件，可以办理「数据迁移与初始化」。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /西北文旅发展有限公司（示例）/ }));
    expect(screen.getByText('客户层级不在「数据迁移与初始化」的适用范围内。')).toBeInTheDocument();
    expect(screen.getByText(/仅向 标准版、专业版、旗舰版 开放/)).toBeInTheDocument();
    expect(within(advicePanel).getByText('案例证据：客户尚未提供字段清单')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /专属客户成功经理/ }));
    fireEvent.click(screen.getByRole('button', { name: /星海医疗科技（示例）/ }));
    expect(screen.getByText('符合条件，可以办理「专属客户成功经理」。')).toBeInTheDocument();

    enter('客户名称', '星海 <医疗> & 科技');
    fireEvent.click(screen.getByRole('button', { name: '导出建议' }));

    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toBe('增值服务建议-星海 _医疗_ & 科技-专属客户成功经理.html');
    const html = await readBlob(file);
    expect(html).toContain('星海 &lt;医疗&gt; &amp; 科技');
    expect(html).not.toContain('<医疗>');
    expect(html).toContain('增值服务目录 V3 · 2.1');
    expect(html).toContain('CRM 合同 HX-2026-031');
    expect(html).toContain('客户经理在 CRM 提交');
    expect(html).toContain('2026-03-20 季度回顾');
    expect(html).toContain('示例数据（虚构）');
  });

  it('blocks saving incomplete catalogue or case data and reports the exact fields', async () => {
    const backend = workspaceServer();
    render(<App />);
    await loadSample();

    enter('依据出处 1', '');
    enter('客户名称', '');
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));

    expect(
      screen.getByText('「数据迁移与初始化」的第 1 项适用条件缺少依据出处。'),
    ).toBeInTheDocument();
    expect(screen.getByText('客户案例 1 缺少客户名称。')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    enter('依据出处 1', '交付手册 · 3.1');
    enter('客户名称', '华东精密制造集团（示例）');
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));

    expect(await screen.findByText('记录已保存')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(2);
  });

  it('keeps notes and case facts when saving fails, then persists them and isolates another account', async () => {
    const backend = workspaceServer();
    const first = render(<App />);
    await loadSample();

    const notes = '客户确认 4 月 25 日试迁，需在 4 月 20 日前补对接人信息。';
    enter('跟进记录', notes);
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');
    expect(screen.getByLabelText('跟进记录')).toHaveValue(notes);
    expect(screen.getByRole('radio', { name: '未核实：客户侧已指定迁移对接人' })).toBeChecked();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));
    expect(await screen.findByText('记录已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        fixture: 'sample',
        activeServiceId: 'svc-migration',
        activeCaseId: 'case-east',
      },
    });

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('跟进记录')).toHaveValue(notes);

    act(() => signIn('colleague'));
    expect(
      await screen.findByRole('heading', { name: '还没有服务目录和客户案例' }),
    ).toBeInTheDocument();
  });

  it('reloads a newer revision after a conflict without discarding the current notes', async () => {
    const backend = workspaceServer();
    const write = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await loadSample();

    enter('跟进记录', '保留的跟进记录');
    backend.bumpNextWrite();
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '其他窗口已保存新版本，请先重新加载。',
    );
    expect(screen.getByLabelText('跟进记录')).toHaveValue('保留的跟进记录');
    expect(screen.getByRole('button', { name: '保存记录' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前编辑已保留。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存记录' }));

    expect(await screen.findByText('记录已保存')).toBeInTheDocument();
    expect(write.mock.calls.map((call) => call[3].revision)).toEqual([0, 1]);
  });
});
