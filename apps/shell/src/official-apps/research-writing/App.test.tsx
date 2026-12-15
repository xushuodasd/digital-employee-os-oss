import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-research-writing';
const app: ApiApp = {
  id: appId,
  name: '一站式论文写作平台',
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

function paperServer() {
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
        data: { ...input.data, title: '另一窗口的论文题目' },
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

function addSection(heading: string, content: string) {
  fireEvent.click(screen.getByRole('button', { name: '添加章节' }));
  enter('章节标题', heading);
  enter('章节正文', content);
}

function addSource(key: string, authors: string, year: string, title: string, venue = '') {
  fireEvent.click(screen.getByRole('button', { name: '录入文献' }));
  enter('引用标记', key);
  enter('文献作者', authors);
  enter('年份', year);
  enter('文献标题', title);
  if (venue) enter('期刊或出版方', venue);
  fireEvent.click(screen.getByRole('button', { name: '确认添加文献' }));
}

function readBlob(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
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

describe('一站式论文写作平台', () => {
  it('writes, cites, snapshots, saves and exports a paper with a generated bibliography', async () => {
    const backend = paperServer();
    const first = render(<App />);
    await screen.findByLabelText('论文题目');
    enter('论文题目', '社区参与与更新机制研究');
    enter('作者', '林一');
    enter('关键词', '社区参与；城市更新');
    enter('摘要', '本文基于实地访谈，讨论社区参与在城市更新中的作用。');

    addSection('引言', '社区参与是城市更新的重要机制。<script>alert(1)</script>');
    addSource('zhang2024', '张明', '2024', '社区参与的城市实践', '城市研究');
    fireEvent.click(screen.getByRole('button', { name: '插入引用 zhang2024' }));
    expect(screen.getByLabelText('章节正文')).toHaveValue(
      '社区参与是城市更新的重要机制。<script>alert(1)</script>[@zhang2024]',
    );

    addSection('结论', '结论部分回应研究问题。');
    addSource('li2023', '李华', '2023', '城市更新中的居民协作', '城市发展研究');
    fireEvent.click(screen.getByRole('button', { name: '插入引用 li2023' }));
    addSource('wang2020', '王强', '2020', '城市治理笔记');

    fireEvent.click(screen.getByRole('button', { name: /版本记录/ }));
    enter('快照说明', '完成初稿');
    fireEvent.click(screen.getByRole('button', { name: '创建版本快照' }));
    expect(screen.getByText('快照已加入草稿，保存后写入版本记录。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存论文' }));
    expect(await screen.findByText('所有更改已保存')).toBeInTheDocument();
    const stored = backend.records.get('Bearer token-writer');
    expect(stored?.data).toMatchObject({
      version: 1,
      title: '社区参与与更新机制研究',
      revisions: [{ label: '完成初稿' }],
      sections: [{ heading: '引言' }, { heading: '结论' }],
      sources: [{ citeKey: 'zhang2024' }, { citeKey: 'li2023' }, { citeKey: 'wang2020' }],
    });

    fireEvent.click(screen.getByRole('button', { name: '导出论文 HTML' }));
    expect(saveBlobDownload).toHaveBeenCalledTimes(1);
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toBe('论文-社区参与与更新机制研究.html');
    const source = await readBlob(file);
    const document = new DOMParser().parseFromString(source, 'text/html');
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('社区参与是城市更新的重要机制。');
    expect(document.body.textContent).toContain('<script>alert(1)</script>');
    expect(document.body.textContent).toContain('参考文献');
    expect(document.querySelector('#ref-1')?.textContent).toContain('张明');
    expect(document.querySelector('#ref-2')?.textContent).toContain('李华');
    expect(document.body.textContent).not.toContain('王强');
    expect(document.querySelectorAll('sup.cite')).toHaveLength(2);
    expect(screen.getByText('已导出论文 HTML，共 2 条参考文献。')).toBeInTheDocument();

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('论文题目')).toHaveValue('社区参与与更新机制研究');
    expect(screen.getByLabelText('章节正文')).toHaveValue(
      '社区参与是城市更新的重要机制。<script>alert(1)</script>[@zhang2024]',
    );
    expect(screen.getByRole('button', { name: '插入引用 zhang2024' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '插入引用 li2023' })).toBeInTheDocument();
  });

  it('shows broken citation references, blocks export, and recovers by adding the missing source', async () => {
    paperServer();
    render(<App />);
    await screen.findByLabelText('论文题目');
    enter('论文题目', '待补文献的论文');
    addSection('方法', '分析采用访谈资料[@missing2025]。');

    fireEvent.click(screen.getByRole('button', { name: '导出论文 HTML' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('找不到对应文献');
    expect(saveBlobDownload).not.toHaveBeenCalled();
    const broken = screen.getByRole('region', { name: '待修复引用' });
    expect(broken).toHaveTextContent('missing2025');

    fireEvent.click(within(broken).getByRole('button', { name: '补录文献 missing2025' }));
    expect(screen.getByLabelText('引用标记')).toHaveValue('missing2025');
    enter('文献作者', '王五');
    enter('年份', '2025');
    enter('文献标题', '缺失来源的补录');
    fireEvent.click(screen.getByRole('button', { name: '确认添加文献' }));
    expect(screen.queryByRole('region', { name: '待修复引用' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '导出论文 HTML' }));
    expect(saveBlobDownload).toHaveBeenCalledTimes(1);
    const [file] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    const source = await readBlob(file);
    const document = new DOMParser().parseFromString(source, 'text/html');
    expect(document.querySelector('#ref-1')?.textContent).toContain('王五');
    expect(document.body.textContent).toContain('缺失来源的补录');
  });

  it('keeps the draft after a save failure and saves it on retry', async () => {
    const backend = paperServer();
    render(<App />);
    await screen.findByLabelText('论文题目');
    enter('论文题目', '草稿题目');
    addSection('引言', '暂时无法保存的正文。');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存论文' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('论文题目')).toHaveValue('草稿题目');
    expect(screen.getByLabelText('章节正文')).toHaveValue('暂时无法保存的正文。');
    expect(screen.getByRole('button', { name: '保存论文' })).toBeEnabled();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    expect(await screen.findByText('所有更改已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { title: '草稿题目', sections: [{ heading: '引言', content: '暂时无法保存的正文。' }] },
    });
  });

  it('restores a named snapshot without changing the source library', async () => {
    const backend = paperServer();
    render(<App />);
    await screen.findByLabelText('论文题目');
    enter('论文题目', '第一版题目');
    addSection('引言', '第一版正文。');
    addSource('zhang2024', '张明', '2024', '社区参与的城市实践');
    fireEvent.click(screen.getByRole('button', { name: '插入引用 zhang2024' }));

    fireEvent.click(screen.getByRole('button', { name: /版本记录/ }));
    enter('快照说明', '初稿');
    fireEvent.click(screen.getByRole('button', { name: '创建版本快照' }));
    fireEvent.click(screen.getByRole('button', { name: '保存论文' }));
    expect(await screen.findByText('所有更改已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')?.revision).toBe(1);

    enter('论文题目', '第二版题目');
    enter('章节正文', '第二版正文。');
    fireEvent.click(screen.getByRole('button', { name: '恢复版本 初稿' }));
    expect(screen.getByLabelText('论文题目')).toHaveValue('第一版题目');
    expect(screen.getByLabelText('章节正文')).toHaveValue('第一版正文。[@zhang2024]');
    expect(screen.getByRole('button', { name: '插入引用 zhang2024' })).toBeInTheDocument();
    expect(screen.getByText(/已恢复版本「初稿」/)).toBeInTheDocument();
    // Restoring must register as an unsaved edit even though the restored fields
    // match the previously saved record, so the success text cannot be stale.
    expect(await screen.findByText('有未保存的编辑')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存论文' }));
    await waitFor(() => {
      expect(backend.records.get('Bearer token-writer')?.revision).toBe(2);
    });
    expect(await screen.findByText('所有更改已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 2,
      data: {
        title: '第一版题目',
        revisions: [{ label: '初稿' }],
        sources: [{ citeKey: 'zhang2024', authors: '张明' }],
        sections: [{ heading: '引言', content: '第一版正文。[@zhang2024]' }],
      },
    });
  });
});
