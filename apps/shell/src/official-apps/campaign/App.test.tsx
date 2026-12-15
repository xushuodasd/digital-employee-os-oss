import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-campaign';
const app: ApiApp = {
  id: appId,
  name: '投放员工',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'marketing',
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

function campaignServer() {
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

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function leadList() {
  return screen.getByRole('list', { name: '线索列表' });
}

function fillLead(contactName = '林晓', recipient = '138 0013 8000') {
  enter('联系人', contactName);
  enter('公司或机构', '远山书店');
  enter('收件人', recipient);
  enter('负责人', '王敏');
  enter('来源', '园区展会名片');
  enter('备注', '希望了解联合会员方案');
  enter('下次动作时间', '2030-01-02T10:30');
  fireEvent.change(screen.getByLabelText('联系同意'), { target: { value: '已同意' } });
}

async function readBlob(blob: Blob) {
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

describe('投放员工', () => {
  it('runs the invite queue, blocks duplicate or recipient-less leads, exports local files and reopens', async () => {
    const backend = campaignServer();
    const first = render(<App />);

    await screen.findByLabelText('活动名称');
    expect(screen.getByText('队列中还没有线索')).toBeInTheDocument();
    enter('活动名称', '秋季园区招商');
    fillLead();
    fireEvent.click(screen.getByRole('button', { name: '加入队列' }));

    expect(
      await screen.findByText('线索已加入队列。点击「保存活动」后写入本地记录。'),
    ).toBeInTheDocument();
    expect(within(leadList()).getAllByRole('button')).toHaveLength(1);
    expect(within(leadList()).getByText('林晓')).toBeInTheDocument();
    expect(within(leadList()).getByText('待邀约')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '记录邀约（不发送）' }));
    expect(
      await screen.findByText('已记录邀约，未发送任何消息。保存活动后写入本地记录。'),
    ).toBeInTheDocument();
    expect(within(leadList()).getByText('已邀约')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '保存活动' }));
    expect(await screen.findByText('活动已保存')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(2);
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        name: '秋季园区招商',
        leads: [
          {
            contactName: '林晓',
            recipient: '138 0013 8000',
            consent: '已同意',
            status: '已邀约',
            assignee: '王敏',
            nextActionAt: '2030-01-02T10:30',
          },
        ],
      },
    });

    fireEvent.click(screen.getByRole('button', { name: '新增线索' }));
    enter('联系人', '周明');
    enter('收件人', '13800138000');
    enter('负责人', '赵力');
    fireEvent.click(screen.getByRole('button', { name: '加入队列' }));
    expect(await screen.findByText(/同一渠道下已存在相同收件人/)).toBeInTheDocument();
    expect(within(leadList()).getAllByRole('button')).toHaveLength(1);

    enter('收件人', '');
    fireEvent.click(screen.getByRole('button', { name: '加入队列' }));
    expect(await screen.findByText('请填写收件人。')).toBeInTheDocument();
    expect(within(leadList()).getAllByRole('button')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: /分发稿与导出/ }));
    await screen.findByLabelText('分发稿标题');
    enter('分发稿标题', '暖场短信');
    enter('分发稿正文', '诚邀参加秋季选品会。\n<script>alert(1)</script>');
    fireEvent.click(screen.getByRole('button', { name: '导出当前分发稿' }));

    const materialCall = vi.mocked(saveBlobDownload).mock.calls[0];
    expect(materialCall).toBeDefined();
    const [materialBlob, materialName] = materialCall!;
    expect(materialName).toBe('分发稿-暖场短信.html');
    const materialHtml = await readBlob(materialBlob);
    const materialPage = new DOMParser().parseFromString(materialHtml, 'text/html');
    expect(materialPage.querySelector('script')).toBeNull();
    expect(materialPage.body.textContent).toContain('<script>alert(1)</script>');
    expect(materialPage.body.textContent).toContain('未发送');
    expect(backend.requests).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '保存分发稿' }));
    expect(
      await screen.findByText('分发稿已保存到活动。点击「保存活动」后写入本地记录。'),
    ).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '保存活动' }));
    expect(await screen.findByText('活动已保存')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(3);

    fireEvent.click(screen.getByRole('button', { name: '导出跟进任务' }));
    expect(backend.requests).toHaveBeenCalledTimes(3);
    const taskCall = vi.mocked(saveBlobDownload).mock.calls[1];
    expect(taskCall).toBeDefined();
    const [taskBlob, taskName] = taskCall!;
    expect(taskName).toBe('跟进任务-秋季园区招商.html');
    const taskHtml = await readBlob(taskBlob);
    const taskPage = new DOMParser().parseFromString(taskHtml, 'text/html');
    expect(taskPage.body.textContent).toContain('林晓');
    expect(taskPage.body.textContent).toContain('已邀约');
    expect(taskPage.body.textContent).toContain('王敏');
    expect(taskPage.body.textContent).toContain('暖场短信');

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('活动名称')).toHaveValue('秋季园区招商');
    expect(within(leadList()).getByText('林晓')).toBeInTheDocument();
    expect(within(leadList()).getByText('已邀约')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /分发稿与导出/ }));
    expect(await screen.findByRole('button', { name: /暖场短信/ })).toBeInTheDocument();
  });

  it('keeps queue edits on a save error and writes the same payload on retry', async () => {
    const backend = campaignServer();
    render(<App />);
    await screen.findByLabelText('活动名称');
    enter('活动名称', '春季续约');
    fillLead('陈禾', '139 0013 9000');
    fireEvent.click(screen.getByRole('button', { name: '加入队列' }));
    expect(within(leadList()).getByText('陈禾')).toBeInTheDocument();

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存活动' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByText('保存失败，编辑仍保留')).toBeInTheDocument();
    expect(screen.getByLabelText('活动名称')).toHaveValue('春季续约');
    expect(screen.getByLabelText('联系人')).toHaveValue('陈禾');
    expect(within(leadList()).getByText('陈禾')).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存活动' }));
    expect(await screen.findByText('活动已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        name: '春季续约',
        leads: [{ contactName: '陈禾', recipient: '139 0013 9000', status: '待邀约' }],
        materials: [],
      },
    });
  });
});
