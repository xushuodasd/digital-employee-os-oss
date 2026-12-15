import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-quote';
const app: ApiApp = {
  id: appId,
  name: '方案报价生成器',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'office',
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

function quoteServer() {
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
        data: { ...input.data, title: '另一窗口的报价' },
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

async function fillQuote(title = '试点交付报价') {
  await screen.findByLabelText('报价标题');
  enter('报价标题', title);
  enter('客户名称', '东区 <项目组> & 合作者');
  enter('服务范围', '包含验收与交接\n以双方确认范围为准');
  enter('商务条款', '报价有效期 30 天');
  enter('服务名称 1', '安装 <script>alert(1)</script>');
  enter('数量 1', '3');
  enter('单价（元） 1', '0.10');
}

function previewSource() {
  return screen.getByTitle('报价单预览').getAttribute('srcdoc') ?? '';
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('方案报价生成器', () => {
  it('keeps preview and exported HTML aligned, with exact amounts and escaped content', async () => {
    quoteServer();
    render(<App />);
    await fillQuote('试点 / 交付');
    fireEvent.click(screen.getByRole('button', { name: '添加服务项' }));
    enter('服务名称 2', '交接培训');
    enter('计量单位 2', '次');
    enter('数量 2', '1');
    enter('单价（元） 2', '0.20');

    const source = previewSource();
    const document = new DOMParser().parseFromString(source, 'text/html');
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('安装 <script>alert(1)</script>');
    expect(document.body.textContent).toContain('东区 <项目组> & 合作者');
    expect(document.body.textContent).toContain('¥0.50');
    expect(document.body.textContent).toContain('报价有效期 30 天');
    fireEvent.click(screen.getByRole('button', { name: '导出 HTML' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toBe('报价-试点 _ 交付.html');
    const exported = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(file);
    });
    expect(exported).toBe(source);
  });

  it('rejects invalid quantities and prices and does not save or export them', async () => {
    const backend = quoteServer();
    render(<App />);
    await fillQuote();
    expect(screen.getByLabelText('数量 1')).not.toHaveAttribute('maxlength');
    expect(screen.getByLabelText('单价（元） 1')).not.toHaveAttribute('maxlength');
    enter('数量 1', '10000');
    enter('单价（元） 1', '99999999.999');
    fireEvent.click(screen.getByRole('button', { name: '保存报价' }));
    expect(screen.getByRole('alert')).toHaveTextContent('数量须为');
    expect(screen.getByRole('alert')).toHaveTextContent('最多两位小数');
    expect(screen.getByLabelText('数量 1')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: '导出 HTML' }));
    expect(saveBlobDownload).not.toHaveBeenCalled();
    expect(backend.requests).toHaveBeenCalledTimes(1);
    enter('数量 1', '1');
    enter('单价（元） 1', '20');
    fireEvent.click(screen.getByRole('button', { name: '保存报价' }));
    expect(await screen.findByText('报价已保存')).toBeInTheDocument();
  });

  it('keeps the draft on network failure, retries, and reopens only for its own account', async () => {
    const backend = quoteServer();
    const first = render(<App />);
    await fillQuote();
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存报价' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('报价标题')).toHaveValue('试点交付报价');
    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存报价' }));
    expect(await screen.findByText('报价已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { version: 1, items: [{ quantity: 3, unitPriceCents: 10 }] },
    });

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('报价标题')).toHaveValue('试点交付报价');
    expect(screen.getByLabelText('单价（元） 1')).toHaveValue('0.10');
    act(() => signIn('colleague'));
    expect(await screen.findByLabelText('报价标题')).toHaveValue('项目报价单');
    expect(screen.getByLabelText('客户名称')).toHaveValue('');
  });

  it('reopens the current server revision after conflict and keeps the current edits for review', async () => {
    const backend = quoteServer();
    const write = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await fillQuote();
    backend.bumpNextWrite();
    fireEvent.click(screen.getByRole('button', { name: '保存报价' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('其他窗口已保存新版本');
    expect(screen.getByLabelText('报价标题')).toHaveValue('试点交付报价');
    expect(screen.getByRole('button', { name: '保存报价' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前编辑已保留。')).toBeInTheDocument();
    expect(screen.getByLabelText('报价标题')).toHaveValue('试点交付报价');
    fireEvent.click(screen.getByRole('button', { name: '保存报价' }));
    expect(await screen.findByText('报价已保存')).toBeInTheDocument();
    expect(write.mock.calls.map((call) => call[3].revision)).toEqual([0, 1]);
  });
});
