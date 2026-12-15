import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import { decodeSupport } from './support';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-support';
const app: ApiApp = {
  id: appId,
  name: '客服员工',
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

function supportServer() {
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

function readBlob(file: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(file);
  });
}

async function loadSamples() {
  fireEvent.click(await screen.findByRole('button', { name: '载入示例数据' }));
  await screen.findByRole('button', { name: /打开工单 ticket-2048/ });
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('客服员工', () => {
  it('produces an editable reply with an exact policy citation and persists the thread', async () => {
    const backend = supportServer();
    const first = render(<App />);
    await loadSamples();

    expect(await screen.findByText('《示例 · 退换与售后》第 1 行')).toBeInTheDocument();
    const reply = screen.getByLabelText('答复内容') as HTMLTextAreaElement;
    expect(reply).not.toBeDisabled();
    expect(reply.value).toContain('签收后 7 天内可申请无理由退货');

    const answer = '陈静您好，已为您登记退货，请保持包装完整。';
    fireEvent.change(reply, { target: { value: answer } });
    fireEvent.click(screen.getByRole('button', { name: '模拟发送答复' }));
    expect(await screen.findByText('答复已记录到工单，未发送到外部渠道。')).toBeInTheDocument();
    const history = screen.getByRole('region', { name: '对话与处理记录' });
    const recordedReply = within(history).getByText(answer);
    expect(recordedReply).toBeInTheDocument();
    expect(recordedReply.closest('li')).toHaveAttribute('data-kind', 'reply');
    expect(screen.getByLabelText('答复内容')).toHaveValue(answer);

    fireEvent.click(screen.getByRole('button', { name: '保存工作区' }));
    expect(await screen.findByText('工作区已保存。')).toBeInTheDocument();

    const stored = backend.records.get('Bearer token-writer');
    expect(stored?.revision).toBe(1);
    const saved = decodeSupport(stored!.data);
    const ticket = saved.tickets.find(({ id }) => id === 'ticket-2048')!;
    expect(ticket.status).toBe('resolved');
    expect(ticket.replyDraft).toBe(answer);
    expect(ticket.thread[ticket.thread.length - 1]).toMatchObject({
      kind: 'reply',
      actor: '客服员工',
      text: answer,
      citation: { title: '示例 · 退换与售后', line: 1 },
    });

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('答复内容')).toHaveValue(answer);
    const persistedHistory = screen.getByRole('region', { name: '对话与处理记录' });
    expect(within(persistedHistory).getByText(answer)).toBeInTheDocument();
  });

  it('blocks an unknown order and recovers after the order is added', async () => {
    supportServer();
    render(<App />);
    await loadSamples();

    fireEvent.click(screen.getByRole('button', { name: /打开工单 ticket-9999/ }));
    expect(await screen.findByText(/未在本地订单中找到「SO-9999」/)).toBeInTheDocument();
    expect(screen.getByLabelText('答复内容')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '添加缺失订单' }));
    const orderId = await screen.findByLabelText('订单号');
    expect(orderId).toHaveValue('SO-9999');
    fireEvent.change(screen.getByLabelText('客户称呼'), { target: { value: '王强' } });
    fireEvent.change(screen.getByLabelText('订单状态'), { target: { value: 'shipped' } });
    fireEvent.change(screen.getByLabelText('订单金额（元）'), { target: { value: '129.00' } });
    fireEvent.change(screen.getByLabelText('商品摘要'), { target: { value: '手冲咖啡杯 ×1' } });
    fireEvent.click(screen.getByRole('button', { name: '加入订单' }));

    fireEvent.click(screen.getByRole('button', { name: '工单队列' }));
    expect(screen.queryByText(/未在本地订单中找到「SO-9999」/)).not.toBeInTheDocument();
    const reply = (await screen.findByLabelText('答复内容')) as HTMLTextAreaElement;
    expect(reply).not.toBeDisabled();
    expect(reply.value).toContain('订单页');
  });

  it('requires a recorded transfer for an unresolved dispute and exports the escalation', async () => {
    const backend = supportServer();
    render(<App />);
    await loadSamples();

    fireEvent.click(screen.getByRole('button', { name: /打开工单 ticket-2050/ }));
    expect(screen.getByLabelText('答复内容')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('接手方'), { target: { value: '售后主管' } });
    fireEvent.change(screen.getByLabelText('转办原因'), {
      target: { value: '定制商品破损责任需人工确认' },
    });
    fireEvent.change(screen.getByLabelText('处理人'), { target: { value: '值班坐席' } });
    fireEvent.click(screen.getByRole('button', { name: '记录转办' }));

    expect(await screen.findByText('已记录转办，可在工具栏导出升级单。')).toBeInTheDocument();
    expect(screen.getByText('转人工记录')).toBeInTheDocument();
    const exportButton = screen.getByRole('button', { name: '导出升级单' });
    expect(exportButton).not.toBeDisabled();
    fireEvent.click(exportButton);

    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toBe('客服升级单.md');
    expect(file.type).toBe('text/markdown;charset=utf-8');
    const report = await readBlob(file);
    expect(report).toContain('台灯到货时灯罩破损');
    expect(report).toContain('SO-2050');
    expect(report).toContain('定制商品破损责任需人工确认');
    expect(report).toContain('售后主管');
    expect(report).toContain('值班坐席');
    expect(report).toContain('客户争议：是');

    fireEvent.click(screen.getByRole('button', { name: '保存工作区' }));
    expect(await screen.findByText('工作区已保存。')).toBeInTheDocument();
    const saved = decodeSupport(backend.records.get('Bearer token-writer')!.data);
    expect(saved.tickets.find(({ id }) => id === 'ticket-2050')?.escalation).toMatchObject({
      mode: 'route',
      destination: '售后主管',
      reason: '定制商品破损责任需人工确认',
      actor: '值班坐席',
    });
  });

  it('keeps the edited reply after a save failure and saves it on retry', async () => {
    const backend = supportServer();
    render(<App />);
    await loadSamples();

    const answer = '先保留这条答复，稍后重试。';
    fireEvent.change(screen.getByLabelText('答复内容'), { target: { value: answer } });
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存工作区' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('答复内容')).toHaveValue(answer);

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存工作区' }));
    expect(await screen.findByText('工作区已保存。')).toBeInTheDocument();
    const saved = decodeSupport(backend.records.get('Bearer token-writer')!.data);
    expect(saved.tickets.find(({ id }) => id === 'ticket-2048')?.replyDraft).toBe(answer);
  });
});
