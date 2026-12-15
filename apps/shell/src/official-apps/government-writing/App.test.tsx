import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-government-writing';
const app: ApiApp = {
  id: appId,
  name: 'AI 公文协作助手',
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

function governmentServer() {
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
        data: { ...input.data, title: '另一窗口的公文' },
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

async function fillDocument() {
  await screen.findByLabelText('公文标题');
  enter('公文标题', '关于开展<档案>检查的通知');
  enter('责任单位', '综合办公室');
  enter('成文日期', '2026-12-10');
  enter('正文来源与素材', '检查范围包括机关各科室。\n请于12月20日前完成自查。');
  fireEvent.click(screen.getByRole('button', { name: '生成初稿' }));
}

function bodyValue() {
  return (screen.getByLabelText('公文正文') as HTMLTextAreaElement).value;
}

function previewSource() {
  return screen.getByTitle('公文清稿预览').getAttribute('srcdoc') ?? '';
}

function readBlob(blob: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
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

describe('AI 公文协作助手', () => {
  it('drafts, annotates, saves a revision and exports the same escaped printable HTML', async () => {
    const backend = governmentServer();
    const first = render(<App />);
    await fillDocument();

    expect(bodyValue()).toContain('现将有关事项通知如下：');
    expect(bodyValue()).toContain('请于12月20日前完成自查。');
    expect(bodyValue()).toContain('特此通知。');

    enter('引用片段（选填）', '检查范围');
    enter('核稿意见', '补充检查时限和责任科室');
    fireEvent.click(screen.getByRole('button', { name: '添加核稿意见' }));
    expect(screen.getByText('补充检查时限和责任科室')).toBeInTheDocument();
    enter('审阅反馈', '请核对落款日期后按流程报审。');
    enter('本次修订说明', '初稿');

    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByText('已保存并记录第 1 版。')).toBeInTheDocument();
    expect(screen.getByText('第 1 版')).toBeInTheDocument();

    const record = backend.records.get('Bearer token-writer')!;
    expect(record.revision).toBe(1);
    expect(record.data).toMatchObject({
      version: 1,
      genre: 'notice',
      title: '关于开展<档案>检查的通知',
      unit: '综合办公室',
      issueDate: '2026-12-10',
      reviewNote: '请核对落款日期后按流程报审。',
      revisions: [{ number: 1, note: '初稿' }],
    });
    expect(record.data.annotations).toHaveLength(1);
    expect(record.data.annotations).toEqual([
      expect.objectContaining({
        quote: '检查范围',
        note: '补充检查时限和责任科室',
        resolved: false,
      }),
    ]);

    const source = previewSource();
    fireEvent.click(screen.getByRole('button', { name: '导出清稿 HTML' }));
    const [blob, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toBe('通知-关于开展_档案_检查的通知.html');
    const exported = await readBlob(blob);
    expect(exported).toBe(source);
    const document = new DOMParser().parseFromString(exported, 'text/html');
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('关于开展<档案>检查的通知');
    expect(document.body.textContent).toContain('特此通知。');
    expect(document.body.textContent).toContain('综合办公室');
    expect(document.body.textContent).toContain('2026年12月10日');
    expect(document.body.textContent).toContain('不含公章与审批结论');

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('公文标题')).toHaveValue('关于开展<档案>检查的通知');
    expect(screen.getByText('第 1 版')).toBeInTheDocument();
    expect(screen.getByText('补充检查时限和责任科室')).toBeInTheDocument();

    enter('公文正文', '临时改写的正文');
    fireEvent.click(screen.getByRole('button', { name: '恢复此版' }));
    expect(screen.getByText(/将第 1 版载入编辑区/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认恢复' }));
    expect(bodyValue()).toContain('特此通知。');
    expect(bodyValue()).not.toContain('临时改写的正文');
  });

  it('guards empty required ingredients before generating, saving or exporting', async () => {
    const backend = governmentServer();
    render(<App />);
    await screen.findByLabelText('公文标题');

    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('请填写公文标题。');
    expect(alert).toHaveTextContent('请填写责任单位。');
    expect(alert).toHaveTextContent('请选择有效的成文日期。');
    expect(alert).toHaveTextContent('请填写正文来源与素材。');
    expect(alert).toHaveTextContent('请填写公文正文。');
    expect(screen.queryByTitle('公文清稿预览')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '导出清稿 HTML' }));
    expect(saveBlobDownload).not.toHaveBeenCalled();

    enter('公文标题', '关于设备更新的请示');
    enter('责任单位', '信息中心');
    enter('成文日期', '2026-12-11');
    fireEvent.click(screen.getByRole('radio', { name: /请示/ }));
    fireEvent.click(screen.getByRole('button', { name: '生成初稿' }));
    expect(screen.getByRole('alert')).toHaveTextContent('请填写正文来源与素材。');
    expect(screen.queryByText('请填写公文正文。')).not.toBeInTheDocument();

    enter('正文来源与素材', '现有终端已超过使用年限，申请分批更新。');
    fireEvent.click(screen.getByRole('button', { name: '生成初稿' }));
    expect(bodyValue()).toContain('以上请示，妥否，请批示。');

    enter('公文正文', '');
    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写公文正文。');
    expect(backend.requests).toHaveBeenCalledTimes(1);
    expect(backend.records.get('Bearer token-writer')).toBeUndefined();
  });

  it('keeps the edited draft after a save failure and succeeds on retry', async () => {
    const backend = governmentServer();
    render(<App />);
    await fillDocument();
    enter('公文正文', '修改后的正文，包含特此通知。');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');
    expect(bodyValue()).toBe('修改后的正文，包含特此通知。');
    expect(screen.queryByText('第 1 版')).not.toBeInTheDocument();
    expect(screen.getByLabelText('本次修订说明')).toHaveValue('');

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByText('已保存并记录第 1 版。')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { body: '修改后的正文，包含特此通知。', revisions: [{ number: 1 }] },
    });
  });

  it('reloads the current revision after a conflict without discarding edits', async () => {
    const backend = governmentServer();
    render(<App />);
    await fillDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByText('已保存并记录第 1 版。')).toBeInTheDocument();

    enter('公文标题', '关于开展<档案>检查的通知（修订）');
    backend.bumpNextWrite();
    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('其他窗口已保存新版本');
    expect(screen.getByLabelText('公文标题')).toHaveValue('关于开展<档案>检查的通知（修订）');
    expect(screen.getByRole('button', { name: '保存并记录版本' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前编辑已保留。')).toBeInTheDocument();
    expect(screen.getByLabelText('公文标题')).toHaveValue('关于开展<档案>检查的通知（修订）');

    fireEvent.click(screen.getByRole('button', { name: '保存并记录版本' }));
    expect(await screen.findByText('已保存并记录第 2 版。')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 3,
      data: {
        title: '关于开展<档案>检查的通知（修订）',
        revisions: [{ number: 1 }, { number: 2 }],
      },
    });
  });
});
