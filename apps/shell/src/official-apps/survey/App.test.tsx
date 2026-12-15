import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-survey';
const app: ApiApp = {
  id: appId,
  name: 'AI 问卷',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'form',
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

function surveyServer() {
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
    records,
    requests,
    disconnect: () => {
      offline = true;
    },
    reconnect: () => {
      offline = false;
    },
  };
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

describe('AI 问卷', () => {
  it('collects required answers, preserves earlier answers through option edits, and exports safe CSV', async () => {
    const backend = surveyServer();
    const first = render(<App />);

    await screen.findByLabelText('问卷标题');
    fireEvent.click(screen.getByRole('button', { name: '载入示例问卷' }));
    expect(await screen.findByText(/示例模式：/)).toBeInTheDocument();
    expect(screen.getByLabelText('问卷标题')).toHaveValue('培训需求调研');

    // The sample answers form an explicitly labelled report of their own.
    fireEvent.click(screen.getByRole('button', { name: /^答卷汇总/ }));
    expect(await screen.findByText('共 3 份示例答卷')).toBeInTheDocument();
    expect(
      screen.getByText('以下为内置示例答卷，仅用于演示，不计入正式收集。'),
    ).toBeInTheDocument();

    // An in-progress answer belongs to the user, so the transition must not drop it.
    fireEvent.click(screen.getByRole('button', { name: '填写测试' }));
    expect(screen.getByRole('button', { name: '提交答卷' })).toBeDisabled();
    expect(screen.getByText(/示例模式不会记录新答卷/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('第 1 题作答'), {
      target: { value: '过渡前输入的回答' },
    });

    // Deliberately leave the sample report and start collecting real replies.
    fireEvent.click(screen.getByRole('button', { name: '清空示例答卷并开始收集' }));
    expect(screen.queryByText(/示例模式：/)).not.toBeInTheDocument();
    expect(screen.getByText('0 份答卷在此草稿中')).toBeInTheDocument();
    expect(screen.getByLabelText('第 1 题作答')).toHaveValue('过渡前输入的回答');

    fireEvent.click(screen.getByRole('button', { name: '清空填写' }));
    fireEvent.click(screen.getByRole('button', { name: '提交答卷' }));
    expect(screen.getByRole('alert')).toHaveTextContent('第 1 题为必答');
    expect(screen.getByRole('alert')).toHaveTextContent('第 4 题为必答');

    fireEvent.change(screen.getByLabelText('第 1 题作答'), {
      target: { value: '=SUM(A1,A2) 需求，含"引号"' },
    });
    fireEvent.click(screen.getByLabelText('笔记本电脑'));
    fireEvent.click(screen.getByLabelText('数据看板'));
    fireEvent.click(screen.getByLabelText('流程自动化'));
    fireEvent.click(screen.getByLabelText('4 分'));
    fireEvent.click(screen.getByRole('button', { name: '提交答卷' }));
    expect(await screen.findByText(/已提交第 1 份答卷/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '设计问卷' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑第 2 题：您通常使用哪种设备？' }));
    fireEvent.change(screen.getByLabelText('选项 1'), { target: { value: '轻薄笔记本' } });
    fireEvent.click(screen.getByRole('button', { name: '删除选项 3' }));
    fireEvent.click(screen.getByRole('button', { name: '添加选项' }));
    fireEvent.change(screen.getByLabelText('选项 3'), { target: { value: '移动工作站' } });

    fireEvent.click(screen.getByRole('button', { name: '填写测试' }));
    fireEvent.change(screen.getByLabelText('第 1 题作答'), {
      target: { value: '第二份反馈。' },
    });
    fireEvent.click(screen.getByLabelText('移动工作站'));
    fireEvent.click(screen.getByLabelText('知识库搭建'));
    fireEvent.click(screen.getByLabelText('5 分'));
    fireEvent.click(screen.getByRole('button', { name: '提交答卷' }));
    expect(await screen.findByText(/已提交第 2 份答卷/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '设计问卷' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑第 2 题：您通常使用哪种设备？' }));
    expect(screen.getByLabelText('选项 1')).toHaveValue('轻薄笔记本');
    fireEvent.click(screen.getByRole('button', { name: '删除选项 1' }));
    expect(screen.getByText(/选项已移除/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^答卷汇总/ }));
    expect(await screen.findByText('共 2 份答卷')).toBeInTheDocument();
    const deviceCard = screen.getByRole('region', { name: '第 2 题：您通常使用哪种设备？' });
    expect(within(deviceCard).getByText('轻薄笔记本')).toBeInTheDocument();
    expect(within(deviceCard).getByText('已移除')).toBeInTheDocument();
    expect(within(deviceCard).getByText('移动工作站')).toBeInTheDocument();
    expect(within(deviceCard).getAllByText('1 份 · 50%')).toHaveLength(2);
    expect(within(deviceCard).getByText(/2 份作答/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '导出 CSV' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/csv;charset=utf-8');
    expect(name).toBe('问卷-培训需求调研.csv');
    const csv = await readBlob(file);
    expect(csv).toContain('"答卷编号","提交时间","您最希望在培训中解决什么问题？"');
    expect(csv).toContain('"\'=SUM(A1,A2) 需求，含""引号"""');
    expect(csv).toContain('"轻薄笔记本"');
    expect(csv).toContain('"移动工作站"');
    expect(csv).not.toContain('希望增加现场演练和案例讨论。');

    fireEvent.click(screen.getByRole('button', { name: '保存问卷' }));
    expect(await screen.findByText('问卷已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')?.data.responses).toHaveLength(2);

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('问卷标题')).toHaveValue('培训需求调研');
    expect(screen.queryByText(/示例模式：/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^答卷汇总/ }));
    expect(await screen.findByText('共 2 份答卷')).toBeInTheDocument();
  });

  it('keeps edits when saving fails and retries after reconnecting', async () => {
    const backend = surveyServer();
    render(<App />);

    await screen.findByLabelText('问卷标题');
    fireEvent.click(screen.getByRole('button', { name: '载入示例问卷' }));
    fireEvent.click(
      screen.getByRole('button', { name: '编辑第 1 题：您最希望在培训中解决什么问题？' }),
    );
    fireEvent.change(screen.getByLabelText('题干'), {
      target: { value: '您最想解决的现场问题是什么？' },
    });

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存问卷' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('题干')).toHaveValue('您最想解决的现场问题是什么？');
    expect(screen.getByRole('button', { name: '保存问卷' })).toBeEnabled();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存问卷' }));
    expect(await screen.findByText('问卷已保存')).toBeInTheDocument();
    const saved = backend.records.get('Bearer token-writer');
    expect(saved?.data.questions).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: '您最想解决的现场问题是什么？' })]),
    );
    expect(saved?.data.sample).toBe(true);
  });
});
