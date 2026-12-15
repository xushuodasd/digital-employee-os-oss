import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import { charCount } from './content';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-content';
const app: ApiApp = {
  id: appId,
  name: '内容员工',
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

const exampleSourceNote = '品牌市场部 <内部> 资料 & 授权 <script>alert(1)</script>';

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function contentServer() {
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
        data: {
          ...input.data,
          brief: {
            ...(input.data.brief as Record<string, unknown>),
            brandName: '另一窗口品牌',
          },
        },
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

async function fillBrief() {
  await screen.findByLabelText('品牌名称');
  enter('品牌名称', '七曜工坊');
  enter('产品名称', '资料舱 2026');
  fireEvent.click(screen.getByRole('radio', { name: /公告通知/ }));
  enter('活动名称', '春季版本公告');
  enter('目标受众', '园区运营与行政团队');
  enter('核心卖点与原始资料', '支持按项目归档资料\n权限跟随组织成员\n可导出交接清单');
  enter('资料来源与授权', exampleSourceNote);
  enter('行动入口（选填）', '登录工作台查看版本说明');
  fireEvent.click(screen.getByLabelText('我确认以上品牌资料与图片属于本品牌或已获授权。'));
}

async function generateDraftsThroughUi() {
  fireEvent.click(screen.getByRole('button', { name: '按资料整理三渠道草稿' }));
  await waitFor(() => expect(screen.getByLabelText('公众号推文 标题')).not.toHaveValue(''));
}

function previewFile(): Promise<string> {
  const [file] = vi.mocked(saveBlobDownload).mock.calls[0]!;
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(file);
  });
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('内容员工', () => {
  it('turns an entered brief into three distinct editable drafts, archives a revision, and exports it', async () => {
    const backend = contentServer();
    render(<App />);
    await fillBrief();
    await generateDraftsThroughUi();

    const wechatBody = screen.getByLabelText('公众号推文 正文') as HTMLTextAreaElement;
    const xiaohongshuBody = screen.getByLabelText('小红书笔记 正文') as HTMLTextAreaElement;
    const weiboBody = screen.getByLabelText('微博短帖 正文') as HTMLTextAreaElement;
    expect(wechatBody.value).toContain('七曜工坊');
    expect(wechatBody.value).toContain('支持按项目归档资料');
    expect(xiaohongshuBody.value).toContain('园区运营与行政团队');
    expect(charCount(weiboBody.value)).toBeLessThanOrEqual(140);
    expect(weiboBody.value).not.toBe(xiaohongshuBody.value);

    enter('公众号推文 标题', '公告｜资料舱版本更新');
    enter('小红书笔记 标题', '资料舱更新');
    enter('微博短帖 正文', '七曜工坊资料舱春季更新，登录工作台查看版本说明。');
    enter('配图说明', '使用品牌蓝色资料库界面截图，标注项目归档入口。');
    enter('替代文本', '资料库项目归档界面，顶部有版本标签。');

    fireEvent.click(screen.getByRole('button', { name: '归档当前稿' }));
    expect(await screen.findByText('已归档第 1 版，并保存当前稿。')).toBeInTheDocument();

    const stored = backend.records.get('Bearer token-writer');
    expect(stored).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        brief: {
          brandName: '七曜工坊',
          productName: '资料舱 2026',
          campaign: 'announcement',
          campaignName: '春季版本公告',
          sourceNote: exampleSourceNote,
        },
        drafts: {
          wechat: { title: '公告｜资料舱版本更新' },
          xiaohongshu: { title: '资料舱更新' },
          weibo: { body: '七曜工坊资料舱春季更新，登录工作台查看版本说明。' },
        },
        asset: {
          altText: '资料库项目归档界面，顶部有版本标签。',
          description: '使用品牌蓝色资料库界面截图，标注项目归档入口。',
          dataUrl: '',
        },
        revisions: [
          {
            sequence: 1,
            campaign: 'announcement',
            campaignName: '春季版本公告',
            asset: {
              altText: '资料库项目归档界面，顶部有版本标签。',
              description: '使用品牌蓝色资料库界面截图，标注项目归档入口。',
            },
          },
        ],
      },
    });
    expect(stored?.data.revisions as unknown[] | undefined).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '导出 HTML' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toBe('内容方案-资料舱 2026.html');

    const source = await previewFile();
    const document = new DOMParser().parseFromString(source, 'text/html');
    expect(document.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain('公告通知');
    expect(document.body.textContent).toContain('春季版本公告');
    expect(document.body.textContent).toContain('公告｜资料舱版本更新');
    expect(document.body.textContent).toContain('资料舱更新');
    expect(document.body.textContent).toContain('资料库项目归档界面，顶部有版本标签。');
    expect(document.body.textContent).toContain('使用品牌蓝色资料库界面截图，标注项目归档入口。');
    expect(document.body.textContent).toContain(exampleSourceNote);
    expect(document.body.textContent).toContain('未调用生成模型');
  });

  it('blocks save and export at a real channel limit and at a missing source confirmation', async () => {
    const backend = contentServer();
    render(<App />);
    await fillBrief();
    fireEvent.click(screen.getByLabelText('我确认以上品牌资料与图片属于本品牌或已获授权。'));
    fireEvent.click(screen.getByRole('button', { name: '按资料整理三渠道草稿' }));
    expect(screen.getAllByText('请确认资料与图片属于本品牌或已获授权。').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('公众号推文 标题')).toHaveValue('');

    fireEvent.click(screen.getByLabelText('我确认以上品牌资料与图片属于本品牌或已获授权。'));
    await generateDraftsThroughUi();

    enter('小红书笔记 标题', '超'.repeat(22));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(
      screen.getAllByText(/小红书笔记标题不能超过 20 个字符（当前 22 个）/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByLabelText('小红书笔记 标题')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: '导出 HTML' }));
    expect(saveBlobDownload).not.toHaveBeenCalled();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    enter('小红书笔记 标题', '资料舱更新');
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('已保存当前稿。')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')?.revision).toBe(1);
  });

  it('keeps the draft after a save failure and lets the operator retry', async () => {
    const backend = contentServer();
    render(<App />);
    await fillBrief();
    await generateDraftsThroughUi();
    enter('公众号推文 标题', '保留的编辑');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('公众号推文 标题')).toHaveValue('保留的编辑');

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('已保存当前稿。')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { drafts: { wechat: { title: '保留的编辑' } } },
    });
  });

  it('archives a revision and restores it with an explicit confirmation', async () => {
    contentServer();
    render(<App />);
    await fillBrief();
    await generateDraftsThroughUi();
    enter('公众号推文 标题', '归档标题');
    fireEvent.click(screen.getByRole('button', { name: '归档当前稿' }));
    expect(await screen.findByText('已归档第 1 版，并保存当前稿。')).toBeInTheDocument();

    enter('公众号推文 标题', '临时修改');
    fireEvent.click(screen.getByRole('button', { name: '恢复此版' }));
    expect(screen.getByText(/恢复将覆盖当前草稿/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认恢复' }));
    expect(screen.getByLabelText('公众号推文 标题')).toHaveValue('归档标题');
    expect(screen.getByText(/已恢复第 1 版到编辑区，尚未保存/)).toBeInTheDocument();
  });

  it('validates an imported image, preserves the brief on rejection, and previews the accepted file', async () => {
    const backend = contentServer();
    render(<App />);
    await fillBrief();
    await generateDraftsThroughUi();

    const fileInput = screen.getByLabelText('选择本地图片');
    fireEvent.change(fileInput, {
      target: { files: [new File(['GIF89a'], '说明.gif', { type: 'image/gif' })] },
    });
    expect(await screen.findByText('仅支持 PNG、JPEG 或 WebP 图片。')).toBeInTheDocument();
    expect(screen.getByLabelText('品牌名称')).toHaveValue('七曜工坊');

    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      ),
      (character) => character.charCodeAt(0),
    );
    fireEvent.change(fileInput, {
      target: { files: [new File([png], '资料库界面.png', { type: 'image/png' })] },
    });
    expect(await screen.findByRole('img')).toHaveAttribute('alt', '配图预览（尚未填写替代文本）');

    fireEvent.change(fileInput, {
      target: { files: [new File([png.slice(0, 8)], '截断.png', { type: 'image/png' })] },
    });
    expect(
      await screen.findByText('图片文件不完整或已损坏，请重新导出后再选择。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('img')).toHaveAttribute('alt', '配图预览（尚未填写替代文本）');
    expect(screen.getByText('资料库界面.png')).toBeInTheDocument();

    fireEvent.change(fileInput, {
      target: { files: [new File([png], '伪装.jpg', { type: 'image/jpeg' })] },
    });
    expect(
      await screen.findByText('文件类型与图片内容不一致，请重新导出后再选择。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('img')).toHaveAttribute('alt', '配图预览（尚未填写替代文本）');

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getAllByText('已选择配图，请填写替代文本。').length).toBeGreaterThan(0);

    enter('替代文本', '资料库项目归档界面');
    expect(await screen.findByRole('img', { name: '资料库项目归档界面' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('已保存当前稿。')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        asset: {
          fileName: '资料库界面.png',
          altText: '资料库项目归档界面',
        },
      },
    });
    const stored = backend.records.get('Bearer token-writer');
    expect((stored?.data.asset as { dataUrl: string }).dataUrl).toMatch(/^data:image\/png;base64,/);

    fireEvent.click(screen.getByRole('button', { name: '导出 HTML' }));
    const source = await previewFile();
    expect(source).toContain('data:image/png;base64,');
    expect(source).toContain('alt="资料库项目归档界面"');
  });

  it('reloads after a conflict without dropping the current edits', async () => {
    const backend = contentServer();
    const write = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await fillBrief();
    await generateDraftsThroughUi();
    enter('公众号推文 标题', '冲突前编辑');
    backend.bumpNextWrite();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('其他窗口已保存新版本，请先重新加载。')).toBeInTheDocument();
    expect(screen.getByLabelText('公众号推文 标题')).toHaveValue('冲突前编辑');

    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前编辑已保留。')).toBeInTheDocument();
    expect(screen.getByLabelText('公众号推文 标题')).toHaveValue('冲突前编辑');
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('已保存当前稿。')).toBeInTheDocument();
    expect(write.mock.calls.map((call) => call[3].revision)).toEqual([0, 1]);
  });
});
