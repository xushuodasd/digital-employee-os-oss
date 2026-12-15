import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-geo';
const app: ApiApp = {
  id: appId,
  name: 'GEO 员工',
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

function geoServer() {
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

async function blobText(blob: Blob) {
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

describe('GEO 员工', () => {
  it('maps questions to pasted evidence, saves, and exports the audit with conflicts', async () => {
    const backend = geoServer();
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '载入示例审计' }));
    expect(screen.getByText('3 组来源数字口径不一致')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /数据可以导出吗/ }));
    expect(screen.getByText(/引用原文存在 1 组口径不一致/)).toBeInTheDocument();
    const exportDetail = document.getElementById('geo-question-sample-q-export');
    expect(exportDetail).not.toBeNull();
    expect(
      within(exportDetail!).getByText(/管理员可按客户、商机和跟进记录导出 CSV/),
    ).toBeInTheDocument();
    expect(screen.getAllByText('有据可引').length).toBeGreaterThanOrEqual(3);

    fireEvent.click(screen.getByRole('button', { name: '保存审计' }));
    expect(await screen.findByText('审计已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { version: 1 },
    });
    expect(backend.records.get('Bearer token-writer')?.data.sources).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: '导出审核报告' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toMatch(/^GEO审核-.*\.html$/);
    const text = await blobText(file);
    expect(text).toContain('问题引用地图与优化清单');
    expect(text).toContain('本报告只依据用户粘贴的 3 份材料');
    expect(text).toContain('导出记录');
    expect(text).toContain('180 天');
    expect(text).toContain('90 天');
    expect(text).toContain('ISO 27001');
    expect(new DOMParser().parseFromString(text, 'text/html').querySelector('script')).toBeNull();
  });

  it('keeps the editable checklist and draft after a save failure, then retries and persists', async () => {
    const backend = geoServer();
    const first = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '载入示例审计' }));
    fireEvent.click(screen.getAllByRole('button', { name: '加入行动清单' })[0]!);
    fireEvent.change(screen.getByLabelText('行动内容 1'), {
      target: { value: '联系产品团队确认季度付费' },
    });
    expect(screen.getByLabelText('行动内容 1')).toHaveValue('联系产品团队确认季度付费');

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存审计' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');
    expect(screen.getByLabelText('行动内容 1')).toHaveValue('联系产品团队确认季度付费');
    expect(screen.getByText('数据可以导出吗？')).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存审计' }));
    expect(await screen.findByText('审计已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        actions: [{ text: '联系产品团队确认季度付费', done: false }],
      },
    });

    first.unmount();
    render(<App />);
    expect(await screen.findByLabelText('行动内容 1')).toHaveValue('联系产品团队确认季度付费');
    expect(screen.getByText('产品资料 · 星图 CRM')).toBeInTheDocument();

    act(() => signIn('colleague'));
    expect(await screen.findByRole('button', { name: '载入示例审计' })).toBeInTheDocument();
  });
});
