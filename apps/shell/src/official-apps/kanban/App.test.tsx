import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import type { KanbanBoard } from './kanban';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const app: ApiApp = {
  id: 'official-kanban',
  name: '项目任务看板',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'collaboration',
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
    user: {
      id,
      orgId: 'studio',
      email: `${id}@example.test`,
      displayName: id,
      roles: ['member'],
    },
    apps: [app],
  });
}

function connect(initial: ApiOfficialAppUserState = { revision: 0, data: {} }) {
  let record = structuredClone(initial);
  let offline = false;
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => structuredClone(record));
  const save = vi
    .spyOn(api, 'saveOfficialAppState')
    .mockImplementation(async (_token, _orgId, _appId, input) => {
      if (offline) throw new ApiError(503, 'OFFLINE', 'offline');
      record = { revision: input.revision + 1, data: structuredClone(input.data) };
      return structuredClone(record);
    });
  return {
    save,
    record: () => record,
    fail: () => {
      offline = true;
    },
    recover: () => {
      offline = false;
    },
  };
}

function dayOffset(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function task(title: string) {
  return screen.getByRole('article', { name: `任务：${title}` });
}

async function addTask(fields: {
  title: string;
  assignee?: string;
  startDate?: string;
  dueDate?: string;
  description?: string;
  dependsOn?: string[];
}) {
  await screen.findByLabelText('任务标题');
  fireEvent.change(screen.getByLabelText('任务标题'), {
    target: { value: fields.title },
  });
  if (fields.assignee) {
    fireEvent.change(screen.getByLabelText('负责人'), {
      target: { value: fields.assignee },
    });
  }
  if (fields.startDate) {
    fireEvent.change(screen.getByLabelText('开始日期'), {
      target: { value: fields.startDate },
    });
  }
  if (fields.dueDate) {
    fireEvent.change(screen.getByLabelText('截止日期'), {
      target: { value: fields.dueDate },
    });
  }
  if (fields.description) {
    fireEvent.change(screen.getByLabelText('任务说明'), {
      target: { value: fields.description },
    });
  }
  for (const dependency of fields.dependsOn ?? []) {
    fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(dependency) }));
  }
  fireEvent.click(screen.getByRole('button', { name: '添加任务' }));
}

function move(title: string, statusLabel: string) {
  fireEvent.click(
    within(task(title)).getByRole('button', {
      name: `将「${title}」移到${statusLabel}`,
    }),
  );
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('项目任务看板', () => {
  it('阻塞依赖、显示延期并在依赖完成后保存导出状态', async () => {
    const backend = connect();
    const view = render(<App />);

    await addTask({
      title: '需求确认',
      assignee: '林晓',
      startDate: dayOffset(-3),
      dueDate: dayOffset(2),
    });
    await addTask({
      title: '开发实现',
      assignee: '周青',
      startDate: dayOffset(-2),
      dueDate: dayOffset(-1),
      dependsOn: ['需求确认'],
    });

    expect(within(task('开发实现')).getByText(/受阻：等待「需求确认」（待开始）/)).toBeVisible();
    expect(within(task('开发实现')).getByText('已延期 1 天')).toBeVisible();
    expect(screen.getByRole('button', { name: /受阻 1/ })).toHaveAttribute('aria-pressed', 'false');

    move('开发实现', '进行中');
    move('开发实现', '待验收');
    move('开发实现', '已完成');
    expect(await screen.findByText(/无法完成「开发实现」/)).toHaveTextContent('等待「需求确认」');
    expect(within(task('开发实现')).getByText('已延期 1 天')).toBeVisible();

    move('需求确认', '进行中');
    move('需求确认', '待验收');
    move('需求确认', '已完成');
    expect(within(task('开发实现')).queryByText(/受阻：等待/)).toBeNull();

    move('开发实现', '已完成');
    expect(within(task('开发实现')).queryByText(/已延期/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '保存看板' }));
    expect(await screen.findByText('看板已保存')).toBeInTheDocument();
    expect(backend.record().data).toMatchObject({
      version: 1,
      title: '项目任务看板',
      cards: [
        { title: '需求确认', assignee: '林晓', status: 'done' },
        { title: '开发实现', assignee: '周青', status: 'done' },
      ],
    });
    const stored = backend.record().data as unknown as KanbanBoard;
    expect(stored.cards[1]?.dependsOn).toEqual([stored.cards[0]?.id]);

    fireEvent.click(screen.getByRole('button', { name: '导出 JSON' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toMatch(/^看板-项目任务看板-\d{4}-\d{2}-\d{2}\.json$/);
    const source = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(file);
    });
    const exported = JSON.parse(source);
    expect(exported).toMatchObject({
      format: 'qiyao-kanban',
      version: 1,
      project: { title: '项目任务看板' },
      summary: {
        total: 2,
        blocked: 0,
        overdue: 0,
        byStatus: { todo: 0, doing: 0, review: 0, done: 2 },
      },
    });
    expect(exported.cards[1]).toMatchObject({
      title: '开发实现',
      status: 'done',
      blocked: false,
      overdueDays: 0,
    });
    expect(exported.cards[1].dependsOn).toEqual([exported.cards[0].id]);

    view.unmount();
    render(<App />);
    expect(await screen.findByRole('article', { name: '任务：开发实现' })).toBeInTheDocument();
    expect(screen.getByText('林晓')).toBeInTheDocument();
    expect(screen.getByText('周青')).toBeInTheDocument();
  });

  it('检测依赖环、拒绝完成并清理删除后的失效依赖', async () => {
    connect();
    render(<App />);

    await addTask({ title: '需求确认' });
    await addTask({ title: '开发实现' });

    fireEvent.click(screen.getByRole('button', { name: '编辑「需求确认」' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /开发实现/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    fireEvent.click(screen.getByRole('button', { name: '编辑「开发实现」' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /需求确认/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    expect(
      within(task('需求确认')).getByText(/依赖环：需求确认 → 开发实现 → 需求确认/),
    ).toBeVisible();
    expect(
      within(task('开发实现')).getByText(/依赖环：开发实现 → 需求确认 → 开发实现/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /依赖环 2/ })).toBeVisible();

    move('需求确认', '进行中');
    move('需求确认', '待验收');
    move('需求确认', '已完成');
    expect(await screen.findByText(/无法完成「需求确认」/)).toHaveTextContent('依赖环');

    fireEvent.click(screen.getByRole('button', { name: '编辑「开发实现」' }));
    fireEvent.click(screen.getByRole('button', { name: '删除任务' }));
    expect(screen.queryByRole('article', { name: '任务：开发实现' })).toBeNull();
    expect(within(task('需求确认')).getByText('依赖任务已不存在：')).toBeVisible();

    fireEvent.click(within(task('需求确认')).getByRole('button', { name: /移除失效依赖/ }));
    expect(within(task('需求确认')).queryByText(/依赖任务已不存在/)).toBeNull();

    move('需求确认', '已完成');
    expect(await screen.findByText('已将「需求确认」移到已完成。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存看板' }));
    expect(await screen.findByText('看板已保存')).toBeInTheDocument();
  });

  it('validates before sending and keeps edits after a failed save', async () => {
    const backend = connect();
    render(<App />);

    await addTask({ title: '数据迁移', assignee: '周青' });
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '保存看板' }));
    expect(screen.getByText('请填写项目名称。')).toBeInTheDocument();
    expect(backend.save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '试点项目' } });
    backend.fail();
    fireEvent.click(screen.getByRole('button', { name: '保存看板' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('项目名称')).toHaveValue('试点项目');

    fireEvent.click(screen.getByRole('button', { name: '编辑「数据迁移」' }));
    fireEvent.change(screen.getByLabelText('任务标题'), { target: { value: '数据迁移二期' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(screen.getByRole('article', { name: '任务：数据迁移二期' })).toBeInTheDocument();

    backend.recover();
    fireEvent.click(screen.getByRole('button', { name: '保存看板' }));
    expect(await screen.findByText('看板已保存')).toBeInTheDocument();
    expect(backend.record().data).toMatchObject({
      version: 1,
      title: '试点项目',
      cards: [{ title: '数据迁移二期', assignee: '周青', status: 'todo' }],
    });
  });
});
