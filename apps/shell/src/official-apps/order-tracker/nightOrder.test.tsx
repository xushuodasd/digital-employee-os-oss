import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  api,
  ApiError,
  type ApiApp,
  type ApiApproval,
  type ApiMember,
  type ApiOfficialAppUserState,
} from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import {
  NIGHT_APPROVAL_KIND,
  NIGHT_APPROVAL_SOURCE,
  NIGHT_FIXTURE,
  createNightApprovalLink,
  emptyNightOrder,
  loadNightFixture,
  nightApprovalPayload,
  type NightOrderState,
} from './nightOrders';

const catalog: ApiApp = {
  id: 'official-order-tracker',
  name: '订单追踪助手',
  entry: 'apps/official-order-tracker',
  version: '1.0.0',
  type: 'native',
  category: 'operations',
  permissions: ['app.open'],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

const members: ApiMember[] = [
  {
    id: 'owner',
    orgId: 'org',
    email: 'owner@example.test',
    displayName: 'Owner',
    roles: ['owner'],
  },
  {
    id: 'viewer',
    orgId: 'org',
    email: 'viewer@example.test',
    displayName: 'Viewer',
    roles: ['viewer'],
  },
];

let stored: ApiOfficialAppUserState;

function signIn(id = 'owner', orgId = 'org', roles: string[] = ['owner']) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}-${orgId}`,
    user: {
      id,
      orgId,
      email: `${id}@example.test`,
      displayName: id === 'viewer' ? 'Demo Viewer' : 'Demo Owner',
      roles,
    },
    apps: [catalog],
  });
}

function makeApproval(overrides: Partial<ApiApproval> = {}): ApiApproval {
  return {
    id: 'approval-night-1',
    kind: NIGHT_APPROVAL_KIND,
    title: '夜间演练放行',
    summary: '合成演练草稿',
    status: 'pending',
    mode: 'any',
    requesterId: 'owner',
    requesterName: 'Owner',
    sourceType: NIGHT_APPROVAL_SOURCE,
    sourceId: 'SHP-demo',
    payload: {},
    steps: [],
    canDecide: false,
    isRequester: true,
    canRemind: false,
    canAddApprover: false,
    canTransfer: false,
    overdue: false,
    waitedMinutes: 0,
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

function nightDesk(night: NightOrderState) {
  return {
    version: 1,
    ordersCsv: '',
    eventsCsv: '',
    asOf: '2026-12-04',
    followups: {},
    night,
  };
}

beforeEach(() => {
  stored = { revision: 0, data: {} };
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => stored);
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (_token, _org, _app, input) => {
    stored = { revision: input.revision + 1, data: structuredClone(input.data) };
    return stored;
  });
  vi.spyOn(api, 'members').mockResolvedValue({ items: members });
  vi.spyOn(api, 'approvals').mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
  signIn();
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

it('loads the synthetic night intake, dedupes replay, keeps deterministic warnings and reopens saved drafts', async () => {
  const page = render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));

  const receipts = screen.getByRole('region', { name: '接单回执' });
  expect(within(receipts).getByText(/收到 7 条事件/)).toBeVisible();
  expect(within(receipts).getByText('库存不足：SKU-COFFEE-12 需 60，现有 48。')).toBeVisible();
  expect(within(receipts).getByText('未知 SKU：SKU-GHOST-99。')).toBeVisible();
  expect(within(receipts).getByText(/重复回放已忽略/)).toBeVisible();
  expect(within(receipts).getByText(/未覆盖原回执/)).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));
  expect(within(receipts).getByText(/重复忽略 6/)).toBeVisible();

  const draftButtons = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  expect(draftButtons).toHaveLength(2);
  fireEvent.click(draftButtons[0] as HTMLElement);
  expect(screen.getByRole('region', { name: '草稿详情' })).toBeVisible();
  expect(screen.getByRole('region', { name: '放行审批' })).toBeVisible();
  expect(screen.getByText('本地演示审批草稿（无执行）')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: '保存订单工作台' }));
  await screen.findByText('订单工作台已保存');
  page.unmount();

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  const reopened = screen.getByRole('region', { name: '待放行草稿' });
  expect(within(reopened).getAllByRole('button')).toHaveLength(2);
  expect(screen.getByRole('region', { name: '接单回执' })).toHaveTextContent(
    '库存不足：SKU-COFFEE-12 需 60，现有 48。',
  );
});

it('submits the exact reviewed payload, locks release until read-back, then records only a local release', async () => {
  const expected = loadNightFixture(emptyNightOrder(), NIGHT_FIXTURE).night;
  const draft = expected.drafts[0];
  if (!draft) throw new Error('expected a fixture draft');

  const create = vi.spyOn(api, 'createApproval').mockImplementation(async (_token, _org, body) => {
    return makeApproval({
      id: 'approval-night-1',
      title: body.title,
      summary: body.summary ?? '',
      sourceId: body.sourceId ?? '',
      payload: body.payload ?? {},
      requesterId: 'owner',
      isRequester: true,
      status: 'pending',
      canDecide: false,
    });
  });

  const page = render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));
  const draftButtons = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  fireEvent.click(draftButtons[0] as HTMLElement);

  fireEvent.click(screen.getByRole('button', { name: '准备真实本地审批' }));
  const approver = await screen.findByRole('combobox', { name: '审批人' });
  expect(approver).toHaveValue('viewer');
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));
  await screen.findByText(/已提交真实本地审批/);

  const body = create.mock.calls[0]?.[2];
  if (!body) throw new Error('expected approval body');
  expect(body).toMatchObject({
    kind: NIGHT_APPROVAL_KIND,
    sourceType: NIGHT_APPROVAL_SOURCE,
    sourceId: draft.id,
    approvers: ['viewer'],
    submit: true,
  });
  expect(body.payload).toEqual(nightApprovalPayload(draft));

  const releaseButton = () =>
    screen.getByRole('button', { name: '登记演练放行（不执行外部作业）' });
  expect(releaseButton()).toBeDisabled();

  vi.spyOn(api, 'approval').mockResolvedValue(
    makeApproval({
      id: 'approval-night-1',
      status: 'approved',
      sourceId: draft.id,
      payload: nightApprovalPayload(draft) as unknown as Record<string, unknown>,
      requesterId: 'owner',
      isRequester: true,
      canDecide: false,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '读取审批结果' }));
  await screen.findByText(/审批已通过/);
  expect(releaseButton()).toBeEnabled();

  fireEvent.click(releaseButton());
  await screen.findByText(/已在本地登记演练放行/);
  expect(screen.getByText(/本地演练放行已登记/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '保存订单工作台' }));
  await screen.findByText('订单工作台已保存');

  const savedNight = (stored.data as { night?: NightOrderState }).night;
  expect(savedNight?.releases).toHaveLength(1);
  expect(savedNight?.approvals).toHaveLength(1);
  expect(savedNight?.approvals[0]?.status).toBe('approved');
  const savedRelease = savedNight?.releases[0];
  if (!savedRelease) throw new Error('expected a saved local release');

  page.unmount();
  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  const draftButtonsAgain = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  fireEvent.click(draftButtonsAgain[0] as HTMLElement);
  expect(releaseButton()).toBeDisabled();
  const reopenedRelease = await screen.findByText(/本地演练放行已登记/);
  expect(reopenedRelease).toBeVisible();
  expect(reopenedRelease).toHaveTextContent(savedRelease.at);
  expect(reopenedRelease).toHaveTextContent(savedRelease.mode);
  expect(savedRelease).toMatchObject({
    draftId: draft.id,
    mode: 'local_drill_only',
  });
});

it('marks an ambiguous submit as unconfirmed and points to the approval inbox', async () => {
  const create = vi
    .spyOn(api, 'createApproval')
    .mockRejectedValue(new ApiError(503, 'UNAVAILABLE', '审批服务暂时不可用'));

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));
  const draftButtons = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  fireEvent.click(draftButtons[0] as HTMLElement);
  fireEvent.click(screen.getByRole('button', { name: '准备真实本地审批' }));
  await screen.findByRole('combobox', { name: '审批人' });
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));

  const notice = await screen.findByText(/审批提交结果未确认/);
  expect(notice).toHaveTextContent('审批中心或本应用审批收件箱');
  expect(notice).toHaveTextContent('核对前不要重复提交');
  expect(notice).not.toHaveTextContent('未提交');
  expect(create).toHaveBeenCalledTimes(1);
});

it('looks up a scoped matched approval after an unknown create instead of creating again', async () => {
  const expected = loadNightFixture(emptyNightOrder(), NIGHT_FIXTURE).night;
  const draft = expected.drafts[0];
  if (!draft) throw new Error('expected a fixture draft');
  const create = vi
    .spyOn(api, 'createApproval')
    .mockRejectedValue(new ApiError(503, 'UNAVAILABLE', '审批服务暂时不可用'));

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));
  const draftButtons = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  fireEvent.click(draftButtons[0] as HTMLElement);
  fireEvent.click(screen.getByRole('button', { name: '准备真实本地审批' }));
  await screen.findByRole('combobox', { name: '审批人' });
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));
  await screen.findByText(/审批提交结果未确认/);

  const existing = makeApproval({
    id: 'approval-existing-1',
    status: 'pending',
    sourceId: draft.id,
    payload: nightApprovalPayload(draft) as unknown as Record<string, unknown>,
  });
  const lookup = vi.mocked(api.approvals).mockResolvedValue({
    items: [existing],
    total: 1,
    limit: 200,
    offset: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));

  await screen.findByText(/已找到同一草稿的既有审批 approval-existing-1/);
  expect(lookup).toHaveBeenCalledWith(
    'token-owner-org',
    'org',
    expect.objectContaining({ scope: 'created', kind: NIGHT_APPROVAL_KIND }),
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(screen.getByText('approval-existing-1')).toBeVisible();
  expect(screen.queryByRole('button', { name: '创建并提交审批' })).not.toBeInTheDocument();
});

it('attaches an uncertain created draft immediately and retries the same approval id', async () => {
  const expected = loadNightFixture(emptyNightOrder(), NIGHT_FIXTURE).night;
  const draft = expected.drafts[0];
  if (!draft) throw new Error('expected a fixture draft');
  const createdApproval = makeApproval({
    id: 'approval-uncertain-1',
    status: 'draft',
    sourceId: draft.id,
    payload: nightApprovalPayload(draft) as unknown as Record<string, unknown>,
  });
  const create = vi.spyOn(api, 'createApproval').mockResolvedValue(createdApproval);
  const submit = vi
    .spyOn(api, 'submitApproval')
    .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', '无法连接控制面，请确认服务已启动'))
    .mockResolvedValue({
      ...createdApproval,
      status: 'pending',
      submittedAt: '2026-12-05T00:00:00.000Z',
    });

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));
  const draftButtons = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  fireEvent.click(draftButtons[0] as HTMLElement);
  fireEvent.click(screen.getByRole('button', { name: '准备真实本地审批' }));
  await screen.findByRole('combobox', { name: '审批人' });
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));

  const notice = await screen.findByText(
    /审批 approval-uncertain-1 已创建并记录为当前草稿的审批，但提交结果未确认/,
  );
  expect(notice).not.toHaveTextContent('未提交');
  expect(screen.getByText('approval-uncertain-1')).toBeVisible();
  expect(screen.queryByRole('button', { name: '创建并提交审批' })).not.toBeInTheDocument();
  expect(create).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(1);

  vi.spyOn(api, 'approval').mockResolvedValue(createdApproval);
  fireEvent.click(screen.getByRole('button', { name: '提交已创建审批' }));
  await screen.findByText(/已提交既有本地审批 approval-uncertain-1，状态：待审批/);
  expect(create).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]?.[2]).toBe('approval-uncertain-1');
});

it('saves draft A approval plus release and a later draft B approval, then reopens both', async () => {
  const expected = loadNightFixture(emptyNightOrder(), NIGHT_FIXTURE).night;
  const [draftA, draftB] = expected.drafts;
  if (!draftA || !draftB) throw new Error('expected two fixture drafts');

  const create = vi.spyOn(api, 'createApproval').mockImplementation(async (_token, _org, body) => {
    return makeApproval({
      id: body.sourceId === draftA.id ? 'approval-a' : 'approval-b',
      title: body.title,
      summary: body.summary ?? '',
      status: 'pending',
      sourceType: NIGHT_APPROVAL_SOURCE,
      sourceId: body.sourceId ?? '',
      payload: body.payload ?? {},
      requesterId: 'owner',
      isRequester: true,
    });
  });
  vi.spyOn(api, 'approval').mockImplementation(async (_token, _org, approvalId) => {
    return makeApproval({
      id: approvalId,
      status: 'approved',
      sourceType: NIGHT_APPROVAL_SOURCE,
      sourceId: draftA.id,
      payload: nightApprovalPayload(draftA) as unknown as Record<string, unknown>,
      requesterId: 'owner',
      isRequester: true,
    });
  });

  const page = render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: '载入夜间合成夹具' }));

  fireEvent.click(screen.getByRole('button', { name: `查看放行草稿 ${draftA.id}` }));
  fireEvent.click(screen.getByRole('button', { name: '准备真实本地审批' }));
  await screen.findByRole('combobox', { name: '审批人' });
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));
  await screen.findByText(/已提交真实本地审批 approval-a/);
  fireEvent.click(screen.getByRole('button', { name: '读取审批结果' }));
  await screen.findByText(/审批已通过/);
  fireEvent.click(screen.getByRole('button', { name: '登记演练放行（不执行外部作业）' }));
  await screen.findByText(/已在本地登记演练放行/);

  fireEvent.click(screen.getByRole('button', { name: `查看放行草稿 ${draftB.id}` }));
  fireEvent.click(screen.getByRole('button', { name: '准备真实本地审批' }));
  await screen.findByRole('combobox', { name: '审批人' });
  fireEvent.click(screen.getByRole('button', { name: '创建并提交审批' }));
  await screen.findByText(/已提交真实本地审批 approval-b/);

  fireEvent.click(screen.getByRole('button', { name: '保存订单工作台' }));
  await screen.findByText('订单工作台已保存');
  const savedNight = (stored.data as { night?: NightOrderState }).night;
  expect(savedNight?.approvals.map((approval) => approval.id)).toEqual([
    'approval-a',
    'approval-b',
  ]);
  expect(savedNight?.releases).toEqual([
    expect.objectContaining({ draftId: draftA.id, approvalId: 'approval-a' }),
  ]);
  expect(create).toHaveBeenCalledTimes(2);

  page.unmount();
  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  fireEvent.click(screen.getByRole('button', { name: `查看放行草稿 ${draftA.id}` }));
  expect(await screen.findByText(/本地演练放行已登记/)).toHaveTextContent('local_drill_only');
  expect(screen.getByText('approval-a')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: `查看放行草稿 ${draftB.id}` }));
  expect(screen.getByText('approval-b')).toBeVisible();
  expect(screen.getByRole('button', { name: '登记演练放行（不执行外部作业）' })).toBeDisabled();
});

it('keeps release unavailable after a rejected read-back and records no local execution', async () => {
  const loaded = loadNightFixture(emptyNightOrder(), NIGHT_FIXTURE).night;
  const draft = loaded.drafts[0];
  if (!draft) throw new Error('expected a fixture draft');
  const pending = makeApproval({
    id: 'approval-reject-1',
    status: 'pending',
    sourceId: draft.id,
    payload: nightApprovalPayload(draft) as unknown as Record<string, unknown>,
  });
  const link = createNightApprovalLink(pending, draft, '2026-12-05T00:00:00.000Z');
  if (!link) throw new Error('expected approval link');
  stored = { revision: 4, data: nightDesk({ ...loaded, approvals: [link] }) };
  const approve = vi.spyOn(api, 'approveApproval');

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  const draftButtons = within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole(
    'button',
  );
  fireEvent.click(draftButtons[0] as HTMLElement);

  vi.spyOn(api, 'approval').mockResolvedValue(
    makeApproval({
      id: 'approval-reject-1',
      status: 'rejected',
      sourceId: draft.id,
      payload: nightApprovalPayload(draft) as unknown as Record<string, unknown>,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '读取审批结果' }));
  await screen.findByText('审批已驳回，放行操作保持不可用；未执行任何外部操作。');

  const releaseButton = screen.getByRole('button', {
    name: '登记演练放行（不执行外部作业）',
  });
  expect(releaseButton).toBeDisabled();
  fireEvent.click(releaseButton);
  expect(screen.queryByText(/本地演练放行已登记/)).not.toBeInTheDocument();
  expect(approve).not.toHaveBeenCalled();
});

it('lets an authorized local approver decide from the real approval inbox', async () => {
  signIn('viewer', 'org', ['viewer']);
  const pending = makeApproval({
    id: 'approval-inbox-1',
    title: '夜间演练放行 · SHP-INBOX',
    sourceId: 'SHP-INBOX',
    requesterId: 'owner',
    requesterName: 'Owner',
    isRequester: false,
    canDecide: true,
  });
  let decided = false;
  vi.mocked(api.approvals).mockImplementation(async () =>
    decided
      ? { items: [], total: 0, limit: 20, offset: 0 }
      : { items: [pending], total: 1, limit: 20, offset: 0 },
  );
  const approve = vi.spyOn(api, 'approveApproval').mockImplementation(async () => {
    decided = true;
    return makeApproval({ ...pending, status: 'approved', canDecide: false });
  });

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  await screen.findByText('夜间演练放行 · SHP-INBOX');
  fireEvent.click(screen.getByRole('button', { name: '批准' }));
  await screen.findByText(/已批准审批/);

  expect(approve).toHaveBeenCalledWith('token-viewer-org', 'org', 'approval-inbox-1');
  await screen.findByText('当前没有待我处理的夜间放行审批。');
});

it('reopens the night view inside the existing account and tenant scope', async () => {
  const loaded = loadNightFixture(emptyNightOrder(), NIGHT_FIXTURE).night;
  const calls: [string, string][] = [];
  vi.mocked(api.getOfficialAppState).mockImplementation(async (token: string, orgId: string) => {
    calls.push([token, orgId]);
    return orgId === 'org-a'
      ? { revision: 3, data: structuredClone(nightDesk(loaded)) }
      : { revision: 0, data: {} };
  });
  await act(async () => signIn('owner-a', 'org-a'));

  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  expect(
    within(screen.getByRole('region', { name: '待放行草稿' })).getAllByRole('button'),
  ).toHaveLength(2);

  await act(async () => signIn('owner-b', 'org-b'));
  await waitFor(() =>
    expect(calls).toEqual(
      expect.arrayContaining([
        ['token-owner-a-org-a', 'org-a'],
        ['token-owner-b-org-b', 'org-b'],
      ]),
    ),
  );
  fireEvent.click(await screen.findByRole('tab', { name: '夜间值守演练' }));
  expect(screen.getByText(/尚未载入夜间合成演练/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /查看放行草稿/ })).not.toBeInTheDocument();
});
