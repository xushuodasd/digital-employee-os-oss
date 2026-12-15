import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import type { Tender } from './tender';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-tender';
const app: ApiApp = {
  id: appId,
  name: '招标助手',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'procurement',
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

const material = [
  '园区运维服务采购项目',
  '',
  '投标人须具有独立法人资格，并提供营业执照副本。',
  '近三年须具有同类项目业绩，并提供合同关键页复印件。',
  '技术方案评分：满分 40 分。',
  '服务承诺每增加一年加 2 分。',
  '投标文件应密封并在截止时间前送达。',
].join('\n');

const title = '园区运维服务采购项目';

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function tenderServer() {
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
    disconnect: () => {
      offline = true;
    },
    reconnect: () => {
      offline = false;
    },
  };
}

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function importMaterial() {
  expect(await screen.findByText('还没有导入招标材料')).toBeInTheDocument();
  enter('材料标题（选填）', title);
  enter('招标原文', material);
  fireEvent.click(screen.getByRole('button', { name: '导入并整理' }));
  await screen.findByLabelText('响应事项 1');
}

function readBlob(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function readBlobBytes(file: Blob) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('招标助手', () => {
  it('imports plain tender text, keeps exact citations, and exports the real checklist', async () => {
    const backend = tenderServer();
    render(<App />);

    await importMaterial();
    expect(screen.getByRole('heading', { name: '响应清单' })).toBeInTheDocument();
    expect(screen.getByText(/自动识别资格 2 项、评分 2 项/)).toBeInTheDocument();
    expect(screen.getByLabelText('响应事项 1')).toHaveValue(
      '投标人须具有独立法人资格，并提供营业执照副本。',
    );

    fireEvent.click(screen.getByRole('button', { name: '将第 7 行标为资格条款' }));
    expect(screen.getByLabelText('响应事项 5')).toHaveValue('投标文件应密封并在截止时间前送达。');

    fireEvent.change(screen.getByLabelText('证据状态 1'), {
      target: { value: 'evidenced' },
    });
    enter('证据说明 1', '已核对营业执照原件，编号 9131');
    enter('负责人 1', '王岚');
    fireEvent.change(screen.getByLabelText('截止日期 1'), {
      target: { value: '2027-01-15' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存清单' }));
    expect(await screen.findByText('清单已保存')).toBeInTheDocument();

    const record = backend.records.get('Bearer token-writer')!;
    expect(record.revision).toBe(1);
    const saved = record.data as unknown as Tender;
    expect(saved.title).toBe(title);
    expect(saved.items).toHaveLength(5);
    expect(saved.items[0]).toMatchObject({
      category: 'qualification',
      citation: {
        line: 3,
        text: '投标人须具有独立法人资格，并提供营业执照副本。',
      },
      evidenceStatus: 'evidenced',
      response: '已核对营业执照原件，编号 9131',
      owner: '王岚',
      dueDate: '2027-01-15',
    });
    expect(saved.items[4]).toMatchObject({
      category: 'qualification',
      citation: { line: 7, text: '投标文件应密封并在截止时间前送达。' },
    });

    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/csv;charset=utf-8');
    expect(name).toBe('招标响应清单-园区运维服务采购项目.csv');
    const bytes = await readBlobBytes(file);
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csv = await readBlob(file);
    expect(csv).toContain(
      '序号,类别,响应事项,证据状态,证据说明,负责人,截止日期,备注,原文摘录,材料,行号',
    );
    expect(csv).toContain('投标文件应密封并在截止时间前送达。');
    expect(csv).toContain('已核对营业执照原件，编号 9131');
    expect(csv).toContain('王岚');
    expect(csv).toContain('2027-01-15');
  });

  it('blocks unevidenced claims, keeps the draft on save failure, and recovers on retry', async () => {
    const backend = tenderServer();
    const first = render(<App />);
    await importMaterial();

    fireEvent.change(screen.getByLabelText('证据状态 1'), {
      target: { value: 'evidenced' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存清单' }));
    expect(await screen.findByText('第 1 条标记为已取证，请填写证据说明。')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    enter('证据说明 1', '已核对营业执照原件');
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存清单' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('证据说明 1')).toHaveValue('已核对营业执照原件');
    expect(screen.getByLabelText('清单标题')).toHaveValue(title);

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存清单' }));
    expect(await screen.findByText('清单已保存')).toBeInTheDocument();

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('清单标题')).toHaveValue(title);
    expect(screen.getByLabelText('证据说明 1')).toHaveValue('已核对营业执照原件');

    act(() => signIn('colleague'));
    expect(await screen.findByText('还没有导入招标材料')).toBeInTheDocument();
  });
});
