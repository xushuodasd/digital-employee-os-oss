import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import { MAX_BODY, type ContractReview } from './contract';
import { contractReviewAppId } from './manifest';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const app: ApiApp = {
  id: contractReviewAppId,
  name: '法务与合同审阅助手',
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

function contractServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${contractReviewAppId}/user-state`) {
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

function savedReview(record: ApiOfficialAppUserState | undefined) {
  if (!record) throw new Error('missing server record');
  return record.data as unknown as ContractReview;
}

async function blobText(blob: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

beforeEach(() => {
  signIn('writer');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('法务与合同审阅助手', () => {
  it('compares clauses, records an editable review, exports evidence, and reopens per account', async () => {
    const backend = contractServer();
    const view = render(<App />);

    expect(screen.getByRole('heading', { name: '法务与合同审阅助手' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '载入示例合同' }));

    const payment = await screen.findByRole('article', { name: '第二条 付款方式' });
    expect(within(payment).getByText('文字调整')).toBeInTheDocument();
    expect(payment.textContent).toContain('30%');
    expect(payment.textContent).toContain('50%');
    expect(payment.querySelectorAll('mark[data-kind="removed"]').length).toBeGreaterThan(0);
    expect(payment.querySelectorAll('mark[data-kind="added"]').length).toBeGreaterThan(0);

    const removed = screen.getByRole('article', { name: '第五条 合同解除' });
    expect(within(removed).getByText('条款删除')).toBeInTheDocument();
    expect(within(removed).getByText('修订版中已无该条款。')).toBeInTheDocument();
    expect(removed.querySelector('mark[data-kind="removed"]')?.textContent).toContain('合同解除');

    const added = screen.getByRole('article', { name: '第六条 数据保护' });
    expect(within(added).getByText('条款新增')).toBeInTheDocument();
    expect(within(added).getByText('原版中没有对应条款。')).toBeInTheDocument();
    expect(added.querySelector('mark[data-kind="added"]')?.textContent).toContain('数据保护');

    fireEvent.change(within(payment).getByLabelText(/^处理状态：/), {
      target: { value: 'confirmed' },
    });
    fireEvent.change(within(payment).getByLabelText(/^风险等级：/), {
      target: { value: 'high' },
    });
    fireEvent.change(within(payment).getByLabelText(/^处理动作：/), {
      target: { value: '与对方确认付款节点后复审' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存审阅记录' }));
    expect(await screen.findByText('审阅记录已保存')).toBeInTheDocument();

    expect(backend.records.get('Bearer token-writer')?.revision).toBe(1);
    const saved = savedReview(backend.records.get('Bearer token-writer'));
    expect(saved.version).toBe(1);
    expect(saved.base.title).toBe('示例 · 服务合同（原版）');
    expect(saved.revised.title).toBe('示例 · 服务合同（修订版）');
    expect(saved.base.body).toContain('第五条 合同解除');
    expect(saved.revised.body).toContain('第六条 数据保护');
    expect(saved.entries).toEqual([
      { key: 'b1:r1', risk: 'high', status: 'confirmed', action: '与对方确认付款节点后复审' },
    ]);

    fireEvent.click(
      within(payment).getByRole('button', {
        name: /原版 · 第二条 付款方式 · 第 \d+–\d+ 行/,
      }),
    );
    const locator = screen.getByRole('region', { name: '原文定位' });
    expect(
      within(locator).getByText(/当前定位：原版第 \d+(?:–\d+)? 行 \/ 修订版第 \d+(?:–\d+)? 行/),
    ).toBeInTheDocument();
    expect(locator.querySelectorAll('[data-clause="true"]').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: '导出审阅清单' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/markdown;charset=utf-8');
    expect(name).toBe('合同审阅清单-示例 · 服务合同（原版）.md');
    const checklist = await blobText(file);
    expect(checklist).toContain('# 合同审阅清单');
    expect(checklist).toContain('## 1. 文字调整 · 第一条 服务范围');
    expect(checklist).toContain('## 2. 文字调整 · 第二条 付款方式');
    expect(checklist).toContain('- 原版条款：第二条 付款方式（原文第');
    expect(checklist).toContain('- 处理状态：已确认');
    expect(checklist).toContain('- 风险等级（审阅人标注）：高');
    expect(checklist).toContain('- 处理动作 / 复审意见：与对方确认付款节点后复审');
    expect(checklist).toContain('> 合同签订后 10 个工作日内');
    expect(checklist).toContain('（修订版新增，原版无对应条款）');
    expect(checklist).toContain('不构成法律意见');

    view.unmount();
    render(<App />);
    const reopened = await screen.findByRole('article', { name: '第二条 付款方式' });
    expect(within(reopened).getByLabelText(/^处理状态：/)).toHaveValue('confirmed');
    expect(within(reopened).getByLabelText(/^风险等级：/)).toHaveValue('high');
    expect(within(reopened).getByLabelText(/^处理动作：/)).toHaveValue('与对方确认付款节点后复审');

    act(() => signIn('colleague'));
    expect(await screen.findByRole('button', { name: '载入示例合同' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: '第二条 付款方式' })).not.toBeInTheDocument();
  });

  it('keeps the review edits when a save fails and persists them after retry', async () => {
    const backend = contractServer();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '载入示例合同' }));

    const payment = await screen.findByRole('article', { name: '第二条 付款方式' });
    fireEvent.change(within(payment).getByLabelText(/^处理状态：/), {
      target: { value: 'confirmed' },
    });
    fireEvent.change(within(payment).getByLabelText(/^处理动作：/), {
      target: { value: '失败后保留的动作' },
    });

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存审阅记录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(within(payment).getByLabelText(/^处理状态：/)).toHaveValue('confirmed');
    expect(within(payment).getByLabelText(/^处理动作：/)).toHaveValue('失败后保留的动作');
    const saveButton = screen.getByRole('button', { name: '保存审阅记录' });
    expect(saveButton).toBeEnabled();

    backend.reconnect();
    fireEvent.click(saveButton);
    expect(await screen.findByText('审阅记录已保存')).toBeInTheDocument();
    expect(savedReview(backend.records.get('Bearer token-writer')).entries).toEqual([
      { key: 'b1:r1', risk: 'none', status: 'confirmed', action: '失败后保留的动作' },
    ]);
  });

  it('rejects an oversized text import and keeps the current source data', async () => {
    contractServer();
    const save = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await screen.findByLabelText('原版正文');
    fireEvent.change(screen.getByLabelText('原版正文'), {
      target: { value: '已输入的原文' },
    });

    const input = screen.getByLabelText('导入原版文本文件');
    const file = new File(['超'.repeat(MAX_BODY + 1)], '过长.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [file] } });
    expect(
      await screen.findByText(`文件超过 ${MAX_BODY} 字，请精简后再导入。`),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('原版正文')).toHaveValue('已输入的原文');

    const wrongType = new File(['abc'], '合同.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [wrongType] } });
    expect(await screen.findByText('请选择 .txt 纯文本文件。')).toBeInTheDocument();
    expect(screen.getByLabelText('原版正文')).toHaveValue('已输入的原文');
    expect(save).not.toHaveBeenCalled();
  });
});
