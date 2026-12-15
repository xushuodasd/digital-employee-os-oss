import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import type { Desk } from './hr';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-hr';
const app: ApiApp = {
  id: appId,
  name: '人事管理系统',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'hr',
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

function hrServer() {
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
    requests,
    records,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blob);
  });
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (quoted) {
      if (char === '"' && source.charAt(index + 1) === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && source.charAt(index + 1) === '\n') index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function loadSample() {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '载入本地示例数据' }));
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('人事管理系统', () => {
  it('saves the local sample and exports only the filtered employee view as CSV', async () => {
    const backend = hrServer();
    await loadSample();
    expect(screen.getByText('有未保存的编辑')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存人事记录' }));
    expect(await screen.findByText('人事记录已保存。')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { version: 1, employees: expect.any(Array) },
    });
    expect(
      (backend.records.get('Bearer token-writer')!.data as unknown as Desk).employees,
    ).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: /^员工/ }));
    enter('搜索员工', 'DEMO-002');
    expect(screen.getByText('示例·周岚')).toBeInTheDocument();
    expect(screen.queryByText('示例·林澄')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '导出筛选员工 CSV' }));
    const [file, fileName] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(fileName).toMatch(/^人事-员工-\d{4}-\d{2}-\d{2}\.csv$/);
    const bytes = await readBlobBytes(file);
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const content = await readBlob(file);
    const rows = parseCsv(content);
    expect(rows[0]).toEqual([
      '工号',
      '姓名',
      '部门',
      '职位',
      '在职状态',
      '入职日期',
      '工位',
      '备注',
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([
      'DEMO-002',
      '示例·周岚',
      '综合部',
      '行政专员',
      '在职',
      '2023-08-01',
      'A-02',
      '',
    ]);
    expect(content).not.toContain('DEMO-001');
  });

  it('blocks duplicate employee identity and overlapping requests without saving', async () => {
    const backend = hrServer();
    await loadSample();
    fireEvent.click(screen.getByRole('button', { name: /^员工/ }));

    enter('工号', 'demo-002');
    enter('姓名', '示例·测试');
    enter('部门', '综合部');
    enter('职位', '行政专员');
    fireEvent.click(screen.getByRole('button', { name: '添加员工' }));
    expect(screen.getByRole('alert')).toHaveTextContent('工号 demo-002 已被其他员工使用');
    expect(screen.queryByText('示例·测试')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^申请/ }));
    fireEvent.change(screen.getByLabelText('申请员工'), {
      target: { value: 'sample-employee-lin' },
    });
    enter('申请事由', '重叠行程');
    enter('开始日期', '2026-12-16');
    enter('结束日期', '2026-12-18');
    enter('目的地', '北区');
    fireEvent.click(screen.getByRole('button', { name: '添加申请' }));
    expect(screen.getByRole('alert')).toHaveTextContent('时间重叠');
    expect(screen.getByRole('alert')).toHaveTextContent('2026-12-15 至 2026-12-17');
    expect(backend.requests).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft after a save failure, retries, and reopens the saved record', async () => {
    const backend = hrServer();
    const first = render(<App />);
    await screen.findByRole('heading', { name: '还没有人事记录' });
    fireEvent.click(screen.getByRole('button', { name: '载入本地示例数据' }));
    fireEvent.click(screen.getByRole('button', { name: /^员工/ }));
    enter('工号', 'DEMO-009');
    enter('姓名', '示例·续存');
    enter('部门', '综合部');
    enter('职位', '行政助理');
    fireEvent.click(screen.getByRole('button', { name: '添加员工' }));
    expect(screen.getByText('示例·续存')).toBeInTheDocument();

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存人事记录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByText('示例·续存')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存人事记录' })).toBeEnabled();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存人事记录' }));
    expect(await screen.findByText('人事记录已保存。')).toBeInTheDocument();
    expect(
      (backend.records.get('Bearer token-writer')!.data as unknown as Desk).employees,
    ).toHaveLength(4);

    first.unmount();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^员工/ }));
    expect(await screen.findByText('示例·续存')).toBeInTheDocument();
  });

  it('rejects an oversized résumé file and preserves the existing source excerpt', async () => {
    hrServer();
    await loadSample();
    fireEvent.click(screen.getByRole('button', { name: /^招聘/ }));
    fireEvent.click(screen.getByRole('button', { name: '编辑应聘者 示例·应聘者甲' }));
    const excerpt = screen.getByLabelText(/简历原文摘录/);
    const original = (excerpt as HTMLTextAreaElement).value;

    const tooLong = new File(['x'.repeat(1300)], 'long-resume.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('导入 .txt / .md 简历'), {
      target: { files: [tooLong] },
    });
    expect(await screen.findByText(/文件内容超过 1200 字/)).toBeInTheDocument();
    expect(excerpt).toHaveValue(original);

    const valid = new File(['示例摘录：本地导入的简历文本。'], 'resume.md', {
      type: 'text/markdown',
    });
    fireEvent.change(screen.getByLabelText('导入 .txt / .md 简历'), {
      target: { files: [valid] },
    });
    await waitFor(() => expect(excerpt).toHaveValue('示例摘录：本地导入的简历文本。'));
    expect(screen.getByLabelText('来源')).toHaveValue('resume.md');
  });
});
