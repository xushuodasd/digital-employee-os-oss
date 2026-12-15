import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-customer-profile';
const app: ApiApp = {
  id: appId,
  name: '客户画像分析器',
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

function profileServer() {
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
    records,
    requests,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function addConversation(title: string, body: string) {
  await screen.findByLabelText('会话标题');
  enter('会话标题', title);
  enter('会话正文', body);
  fireEvent.click(screen.getByRole('button', { name: '添加会话' }));
  await screen.findByRole('button', { name: new RegExp(`第 1 行`) });
}

function chooseLine(line: number) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`第 ${line} 行`) }));
}

function annotate(segment: RegExp, note: string) {
  fireEvent.click(screen.getByRole('radio', { name: segment }));
  enter('依据说明', note);
  fireEvent.click(screen.getByRole('button', { name: '添加标注' }));
}

function exportedFile() {
  const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
  return { file, name };
}

function readBlob(file: Blob) {
  return new Promise<string>((resolve) => {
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

describe('客户画像分析器', () => {
  it('records sourced needs, signals and conflicts, filters segments, saves and exports the profile', async () => {
    const backend = profileServer();
    render(<App />);
    await addConversation(
      '9 月试点沟通',
      [
        '王工：四季度计划上线排班模块。<script>alert(1)</script>',
        '王工：预算已列入部门年度计划。',
        '王工：采购负责人出差，资金审批仍未确认。',
      ].join('\n'),
    );

    chooseLine(1);
    annotate(/^需求/, '客户计划四季度上线排班模块');

    chooseLine(2);
    annotate(/^购买信号/, '预算已列入年度计划');

    chooseLine(3);
    fireEvent.click(screen.getByRole('radio', { name: /^待确认/ }));
    enter('依据说明', '资金审批进度尚未确认');
    fireEvent.click(screen.getByRole('checkbox', { name: '与其他信息存在冲突' }));
    enter('冲突点', '预算已列入计划，但审批进度未知，需向采购负责人核对。');
    fireEvent.click(screen.getByRole('button', { name: '添加标注' }));

    expect(screen.getByText('冲突与矛盾（待核对）')).toBeInTheDocument();
    expect(
      screen.getByText('冲突点：预算已列入计划，但审批进度未知，需向采购负责人核对。'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /筛选需求/ }));
    expect(screen.getByText('客户计划四季度上线排班模块')).toBeInTheDocument();
    expect(screen.queryByText('预算已列入年度计划')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /筛选购买信号/ }));
    expect(screen.getByText('预算已列入年度计划')).toBeInTheDocument();
    expect(screen.queryByText('客户计划四季度上线排班模块')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /筛选全部证据/ }));
    expect(screen.getByText('客户计划四季度上线排班模块')).toBeInTheDocument();
    expect(screen.getByText('预算已列入年度计划')).toBeInTheDocument();

    enter('客户或项目', '华东试点项目');
    enter('画像摘要', '客户计划四季度上线排班模块，预算已列入年度计划；资金审批进度仍待确认。');
    enter('风险与不确定', '资金审批未确认，采购负责人出差。');
    enter('下一步跟进', '下周联系采购负责人确认审批节点。');

    fireEvent.click(screen.getByRole('button', { name: '保存画像' }));
    expect(await screen.findByText('画像已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        customer: '华东试点项目',
        conversations: [{ title: '9 月试点沟通' }],
        annotations: [
          { line: 1, segment: 'need', note: '客户计划四季度上线排班模块', conflict: false },
          { line: 2, segment: 'signal', note: '预算已列入年度计划', conflict: false },
          {
            line: 3,
            segment: 'unknown',
            note: '资金审批进度尚未确认',
            conflict: true,
            conflictNote: '预算已列入计划，但审批进度未知，需向采购负责人核对。',
          },
        ],
      },
    });

    fireEvent.click(screen.getByRole('button', { name: '导出 HTML' }));
    const { file, name } = exportedFile();
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toBe('客户画像-华东试点项目.html');
    const page = new DOMParser().parseFromString(await readBlob(file), 'text/html');
    expect(page.querySelector('script')).toBeNull();
    expect(page.body.textContent).toContain('<script>alert(1)</script>');
    expect(page.body.textContent).toContain('客户计划四季度上线排班模块');
    expect(page.body.textContent).toContain('王工：四季度计划上线排班模块。');
    expect(page.body.textContent).toContain('冲突与矛盾（待核对）');
    expect(page.body.textContent).toContain(
      '冲突点：预算已列入计划，但审批进度未知，需向采购负责人核对。',
    );
    expect(page.body.textContent).toContain('原文出处');
    expect(page.body.textContent).toContain('不对客户个人作评价或决定');
  });

  it('imports a local conversation file and reports rejected files without discarding source data', async () => {
    const backend = profileServer();
    render(<App />);
    await screen.findByLabelText('会话标题');

    const conversationFile = new File(['客户：需要在本季度完成接入。'], '接入沟通.txt', {
      type: 'text/plain',
    });
    const unsupportedFile = new File(['binary'], 'photo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('导入会话文件'), {
      target: { files: [conversationFile, unsupportedFile] },
    });

    expect(await screen.findByText('已导入 1 段会话，1 项未导入。')).toBeInTheDocument();
    expect(
      screen.getByText('photo.png：仅支持 .txt、.md、.csv、.log 或 .json 文件。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '接入沟通' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /第 1 行/ })).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(1);
  });

  it('keeps the annotated draft when saving fails and retries against the same revision', async () => {
    const backend = profileServer();
    const first = render(<App />);
    await addConversation(
      '续费沟通',
      '李经理：需要在月底前完成续费审批。\n李经理：合同金额与去年一致。',
    );
    chooseLine(1);
    annotate(/^购买信号/, '客户需在月底前完成续费审批');
    enter('客户或项目', '南区续费项目');
    enter('画像摘要', '客户计划月底前完成续费审批，合同金额与去年一致。');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存画像' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('客户或项目')).toHaveValue('南区续费项目');
    expect(
      within(screen.getByRole('region', { name: '画像与依据' })).getByText(
        '客户需在月底前完成续费审批',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存画像' })).toBeEnabled();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存画像' }));
    expect(await screen.findByText('画像已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        customer: '南区续费项目',
        annotations: [{ line: 1, segment: 'signal', note: '客户需在月底前完成续费审批' }],
      },
    });

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('客户或项目')).toHaveValue('南区续费项目');
    const citedProfile = within(screen.getByRole('region', { name: '画像与依据' }));
    expect(citedProfile.getByText('客户需在月底前完成续费审批')).toBeInTheDocument();
    const sourceEvidence = within(screen.getByRole('group', { name: '续费沟通 原文行' }));
    expect(sourceEvidence.getByText('李经理：需要在月底前完成续费审批。')).toBeInTheDocument();
  });

  it('requires a cited line for each claim and evidence before saving', async () => {
    const backend = profileServer();
    render(<App />);
    await addConversation('初次接触', '赵总：目前使用的是旧版排班表。');

    enter('客户或项目', '北区试点');
    enter('画像摘要', '客户仍在使用旧版排班表。');
    fireEvent.click(screen.getByRole('button', { name: '保存画像' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      '至少添加一条带原文出处的需求、购买信号或待确认标注。',
    );
    expect(backend.requests).toHaveBeenCalledTimes(1);

    chooseLine(1);
    fireEvent.click(screen.getByRole('button', { name: '添加标注' }));
    expect(screen.getByText('请填写依据说明，说明这行原文支持什么判断。')).toBeInTheDocument();

    enter('依据说明', '客户仍在使用旧版排班表');
    fireEvent.click(screen.getByRole('checkbox', { name: '与其他信息存在冲突' }));
    fireEvent.click(screen.getByRole('button', { name: '添加标注' }));
    expect(screen.getByText('请说明冲突点，便于后续核对。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: '与其他信息存在冲突' }));
    fireEvent.click(screen.getByRole('button', { name: '添加标注' }));
    fireEvent.click(screen.getByRole('button', { name: '保存画像' }));
    expect(await screen.findByText('画像已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        annotations: [
          {
            sourceId: expect.any(String),
            line: 1,
            segment: 'need',
            note: '客户仍在使用旧版排班表',
            conflict: false,
          },
        ],
      },
    });
  });
});
