import { expect, test, type Page } from '@playwright/test';
import type {
  ApiApproval,
  ApiApprovalList,
  ApiMember,
  ApiOfficialAppUserState,
  LoginResult,
} from '../../apps/shell/src/api/client';
import type {
  NightApprovalPayload,
  NightOrderState,
} from '../../apps/shell/src/official-apps/order-tracker/nightOrders';
import { installOrReuseFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

async function signInAs(page: Page, email: string, password: string) {
  await page.goto('/console/os');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.locator('.dock-launchpad')).toBeVisible();
}

function waitForResponse(page: Page, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE') {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === method,
  );
}

test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

test('runs the synthetic night drill, keeps replay warnings and reopens the saved drafts', async ({
  page,
}) => {
  const app = await installOrReuseFromMarket(page, '订单追踪助手');
  await app.getByRole('tab', { name: '夜间值守演练' }).click();
  await app.getByRole('button', { name: '载入夜间合成夹具' }).click();

  const receipts = app.getByRole('region', { name: '接单回执' });
  await expect(receipts.getByText(/收到 7 条事件/)).toBeVisible();
  await expect(receipts.getByText('库存不足：SKU-COFFEE-12 需 60，现有 48。')).toBeVisible();
  await expect(receipts.getByText('未知 SKU：SKU-GHOST-99。')).toBeVisible();
  await expect(receipts.getByText(/重复回放已忽略/)).toBeVisible();

  await app.getByRole('button', { name: '载入夜间合成夹具' }).click();
  await expect(receipts.getByText(/重复忽略 6/)).toBeVisible();

  await app
    .getByRole('button', { name: /查看放行草稿/ })
    .first()
    .click();
  await expect(app.getByRole('region', { name: '草稿详情' })).toContainText('SKU-COFFEE-12');
  await expect(app.getByText('本地演示审批草稿（无执行）')).toBeVisible();
  await expect(app.getByText('实际运行态')).toBeVisible();
  await expect(app.getByText('未接入外部系统')).toBeVisible();

  await app.getByRole('button', { name: '保存订单工作台' }).click();
  await expect(app.getByText('订单工作台已保存')).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^订单追踪助手 /);
  await app.getByRole('tab', { name: '夜间值守演练' }).click();
  await expect(app.getByRole('region', { name: '待放行草稿' })).toContainText('SHP-');
  await app
    .getByRole('button', { name: /查看放行草稿/ })
    .first()
    .click();
  await expect(app.getByRole('region', { name: '草稿详情' })).toContainText('SKU-COFFEE-12');
});

test('keeps the night drill usable at a 390px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const app = await installOrReuseFromMarket(page, '订单追踪助手');
  await app.getByRole('tab', { name: '夜间值守演练' }).click();
  const loadFixture = app.getByRole('button', { name: '载入夜间合成夹具' });
  await expect(loadFixture).toBeInViewport({ ratio: 1 });
  await loadFixture.focus();
  await loadFixture.click();
  await expect(app.getByRole('region', { name: '仓库库存' })).toBeVisible();
  await expect(app.getByRole('region', { name: '接单回执' })).toBeVisible();
  await expect(app.getByRole('region', { name: '待放行草稿' })).toBeVisible();
  await app
    .getByRole('button', { name: /查看放行草稿/ })
    .first()
    .click();
  const detail = app.getByRole('region', { name: '草稿详情' });
  await expect(detail).toContainText('SKU-COFFEE-12');
  const loadedSku = detail.getByRole('cell', { name: 'SKU-COFFEE-12', exact: true });
  await loadedSku.scrollIntoViewIfNeeded();
  await expect(loadedSku).toBeInViewport({ ratio: 1 });
  await expect(app.getByRole('region', { name: '放行审批' })).toBeVisible();
});

test('runs a real two-person night approval and persists exactly one local drill release', async ({
  browser,
  baseURL,
  page,
}) => {
  const app = await installOrReuseFromMarket(page, '订单追踪助手');
  await app.getByRole('tab', { name: '夜间值守演练' }).click();
  await app.getByRole('button', { name: '载入夜间合成夹具' }).click();

  const draftButton = app.getByRole('button', { name: /查看放行草稿/ }).first();
  const draftId = (await draftButton.getAttribute('aria-label'))?.replace('查看放行草稿 ', '');
  expect(draftId).toMatch(/^SHP-/);
  await draftButton.click();
  await expect(app.getByRole('region', { name: '草稿详情' })).toContainText(draftId ?? '');

  const reviewedPayloadText = await app.locator('pre[aria-label="本地演示审批载荷"]').textContent();
  if (!reviewedPayloadText) throw new Error('The night draft has no reviewable payload.');
  const reviewedPayload = JSON.parse(reviewedPayloadText) as {
    draftId: string;
    eventId: string;
    execution: string;
    sourceId: string;
  };
  expect(reviewedPayload).toMatchObject({ draftId, execution: 'none' });

  const membersResponse = page.waitForResponse(
    (response) =>
      /^\/v1\/orgs\/[^/]+\/members$/.test(new URL(response.url()).pathname) &&
      response.request().method() === 'GET',
  );
  await app.getByRole('button', { name: '准备真实本地审批' }).click();
  const members = await membersResponse;
  expect(members.status()).toBe(200);
  const orgId = new URL(members.url()).pathname.split('/')[3];
  const directory = (await members.json()) as { items: ApiMember[] };
  const viewer = directory.items.find((member) => member.email === 'viewer@deos.local');
  if (!viewer) throw new Error('Expected the seeded viewer in the organization directory.');
  expect(viewer.orgId).toBe(orgId);

  const approver = app.getByRole('combobox', { name: '审批人' });
  await expect(approver).toBeVisible();
  await expect(approver.locator('option').filter({ hasText: viewer.displayName })).toHaveCount(1);
  await approver.selectOption(viewer.id);
  await expect(approver).toHaveValue(viewer.id);

  const approvalsPath = `/v1/orgs/${orgId}/approvals`;
  const creating = waitForResponse(page, approvalsPath, 'POST');
  await app.getByRole('button', { name: '创建并提交审批' }).click();
  const createdResponse = await creating;
  expect(createdResponse.status()).toBe(201);
  const created = (await createdResponse.json()) as ApiApproval;
  expect(created).toMatchObject({
    kind: 'order_night_release',
    mode: 'any',
    sourceId: draftId,
    sourceType: 'order_night_shipment',
    status: 'pending',
  });
  expect(created.isRequester).toBe(true);
  expect(created.requesterId).not.toBe(viewer.id);
  expect(created.steps.map((step) => step.approverId)).toContain(viewer.id);
  expect(created.payload).toEqual(reviewedPayload);
  expect(created.summary).toBe(
    `合成演练草稿 ${draftId}，来源 ${reviewedPayload.sourceId}/${reviewedPayload.eventId}。仅登记本地演练，不执行外部作业。`,
  );
  await expect(app.getByText(`已提交真实本地审批 ${created.id}，状态：待审批`)).toBeVisible();

  const releaseButton = app.getByRole('button', { name: '登记演练放行（不执行外部作业）' });
  await expect(releaseButton).toBeDisabled();

  const ownerInboxRead = waitForResponse(page, approvalsPath, 'GET');
  await app.getByRole('button', { name: '刷新收件箱' }).click();
  const ownerInboxResponse = await ownerInboxRead;
  expect(ownerInboxResponse.status()).toBe(200);
  const ownerInbox = (await ownerInboxResponse.json()) as ApiApprovalList;
  expect(ownerInbox.items.some((item) => item.id === created.id)).toBe(false);

  const peerContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    const peerPage = await peerContext.newPage();
    const peerSigningIn = waitForResponse(peerPage, '/v1/auth/login', 'POST');
    await signInAs(peerPage, 'viewer@deos.local', 'viewer1234');
    const peerLogin = await peerSigningIn;
    expect(peerLogin.status()).toBe(200);
    const { user: peer } = (await peerLogin.json()) as LoginResult;
    expect(peer.id).toBe(viewer.id);
    expect(peer.orgId).toBe(orgId);

    const peerApp = await installOrReuseFromMarket(peerPage, '订单追踪助手');
    const initialInbox = waitForResponse(peerPage, approvalsPath, 'GET');
    await peerApp.getByRole('tab', { name: '夜间值守演练' }).click();
    expect((await initialInbox).status()).toBe(200);

    const refreshing = waitForResponse(peerPage, approvalsPath, 'GET');
    await peerApp.getByRole('button', { name: '刷新收件箱' }).click();
    const refreshed = await refreshing;
    expect(refreshed.status()).toBe(200);
    const inbox = (await refreshed.json()) as ApiApprovalList;
    const pending = inbox.items.find((item) => item.id === created.id);
    if (!pending) throw new Error('Expected the created approval in the reviewer inbox.');
    expect(pending).toMatchObject({
      canDecide: true,
      id: created.id,
      isRequester: false,
      sourceId: draftId,
      status: 'pending',
      summary: created.summary,
    });

    const inboxItem = peerApp
      .getByRole('region', { name: '审批收件箱' })
      .getByRole('listitem')
      .filter({ hasText: created.title })
      .first();
    await expect(inboxItem).toBeVisible();
    await expect(inboxItem).toContainText(created.summary);
    await expect(inboxItem).toContainText(`申请人 ${created.requesterName}`);
    await expect(inboxItem).toContainText(`来源 ${draftId}`);

    const approving = waitForResponse(peerPage, `${approvalsPath}/${created.id}/approve`, 'POST');
    await inboxItem.getByRole('button', { name: '批准' }).click();
    const approvedResponse = await approving;
    expect(approvedResponse.status()).toBe(200);
    const approved = (await approvedResponse.json()) as ApiApproval;
    expect(approved).toMatchObject({ id: created.id, sourceId: draftId, status: 'approved' });
    await expect(peerApp.getByText(`已批准审批 ${created.id}（已通过）`)).toBeVisible();
  } finally {
    await peerContext.close();
  }

  const reading = waitForResponse(page, `${approvalsPath}/${created.id}`, 'GET');
  await app.getByRole('button', { name: '读取审批结果' }).click();
  const readResponse = await reading;
  expect(readResponse.status()).toBe(200);
  const current = (await readResponse.json()) as ApiApproval;
  expect(current).toMatchObject({ id: created.id, sourceId: draftId, status: 'approved' });
  expect(current.payload).toEqual(reviewedPayload);

  const approvalPanel = app.getByRole('region', { name: '放行审批' });
  await expect(approvalPanel).toContainText(created.id);
  await expect(approvalPanel).toContainText('已通过');
  await expect(
    app.getByText('审批已通过，且已读取并核对放行内容。可在本轮会话登记本地演练放行。'),
  ).toBeVisible();
  await expect(releaseButton).toBeEnabled();
  await releaseButton.click();
  await expect(
    app.getByText('已在本地登记演练放行。未调用 ERP、库存或支付接口；请保存订单工作台以保留记录。'),
  ).toBeVisible();
  await expect(app.getByText(/本地演练放行已登记：/)).toBeVisible();

  const saving = waitForResponse(
    page,
    `/v1/orgs/${orgId}/apps/official-order-tracker/user-state`,
    'PUT',
  );
  await app.getByRole('button', { name: '保存订单工作台' }).click();
  const savedResponse = await saving;
  expect(savedResponse.status()).toBe(200);
  const saved = (await savedResponse.json()) as ApiOfficialAppUserState;
  const night = saved.data.night as NightOrderState | undefined;
  if (!night) throw new Error('Expected the saved night drill.');
  expect(night.approvals).toEqual([
    expect.objectContaining({ draftId, id: created.id, status: 'approved' }),
  ]);
  expect(night.releases).toHaveLength(1);
  expect(night.releases[0]).toMatchObject({
    approvalId: created.id,
    draftId,
    mode: 'local_drill_only',
  });
  await expect(app.getByText('订单工作台已保存')).toBeVisible();
});

test('keeps two independent night approvals and releases bound to their own stable drafts', async ({
  browser,
  baseURL,
  page,
}) => {
  // The earlier single-release test already owns the demo owner's first draft.
  // A same-tenant viewer submits both approvals here so the two-draft ledger
  // starts from a clean per-account archive, while the demo owner reviews.
  const reviewerApp = await installOrReuseFromMarket(page, '订单追踪助手');
  await reviewerApp.getByRole('tab', { name: '夜间值守演练' }).click();
  // Wait for the reviewer's automatic inbox read before submitting anything, so
  // the explicit refresh later is the request that carries each new approval.
  await expect(reviewerApp.getByRole('button', { name: '刷新收件箱' })).toBeEnabled();

  const requesterContext = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
  });
  try {
    const requesterPage = await requesterContext.newPage();
    const signingIn = waitForResponse(requesterPage, '/v1/auth/login', 'POST');
    await signInAs(requesterPage, 'viewer@deos.local', 'viewer1234');
    const loginResponse = await signingIn;
    expect(loginResponse.status()).toBe(200);
    const { user: requester } = (await loginResponse.json()) as LoginResult;

    const requesterApp = await installOrReuseFromMarket(requesterPage, '订单追踪助手');
    await requesterApp.getByRole('tab', { name: '夜间值守演练' }).click();
    await requesterApp.getByRole('button', { name: '载入夜间合成夹具' }).click();

    const draftButtons = requesterApp.getByRole('button', { name: /查看放行草稿/ });
    await expect(draftButtons).toHaveCount(2);

    const inspectDraft = async (index: number) => {
      const button = draftButtons.nth(index);
      const draftId = (await button.getAttribute('aria-label'))?.replace('查看放行草稿 ', '');
      if (!draftId) throw new Error('Expected a stable night draft id.');
      await button.click();
      await expect(requesterApp.getByRole('region', { name: '草稿详情' })).toContainText(draftId);
      const payloadText = await requesterApp
        .locator('pre[aria-label="本地演示审批载荷"]')
        .textContent();
      if (!payloadText) throw new Error(`The night draft ${draftId} has no reviewable payload.`);
      return { draftId, payload: JSON.parse(payloadText) as NightApprovalPayload };
    };

    const firstDraft = await inspectDraft(0);
    const secondDraft = await inspectDraft(1);
    expect(firstDraft.draftId).not.toBe(secondDraft.draftId);
    expect(firstDraft.payload).toMatchObject({ draftId: firstDraft.draftId, execution: 'none' });
    expect(secondDraft.payload).toMatchObject({ draftId: secondDraft.draftId, execution: 'none' });
    expect(firstDraft.payload.sourceId).not.toBe(secondDraft.payload.sourceId);
    expect(firstDraft.payload.eventId).not.toBe(secondDraft.payload.eventId);

    const releaseButton = requesterApp.getByRole('button', {
      name: '登记演练放行（不执行外部作业）',
    });
    const unapprovedReason = '尚未为当前草稿提交真实本地审批。';

    // Negative baseline: neither allowed draft can be released before approval.
    await draftButtons.nth(0).click();
    await expect(releaseButton).toBeDisabled();
    await expect(requesterApp.getByText(unapprovedReason)).toBeVisible();
    await draftButtons.nth(1).click();
    await expect(releaseButton).toBeDisabled();
    await expect(requesterApp.getByText(unapprovedReason)).toBeVisible();

    await draftButtons.nth(0).click();
    const membersResponse = requesterPage.waitForResponse(
      (response) =>
        /^\/v1\/orgs\/[^/]+\/members$/.test(new URL(response.url()).pathname) &&
        response.request().method() === 'GET',
    );
    await requesterApp.getByRole('button', { name: '准备真实本地审批' }).click();
    const members = await membersResponse;
    expect(members.status()).toBe(200);
    const orgId = new URL(members.url()).pathname.split('/')[3];
    const directory = (await members.json()) as { items: ApiMember[] };
    const reviewer = directory.items.find((member) => member.email === 'demo@deos.local');
    if (!reviewer) throw new Error('Expected the seeded owner in the organization directory.');
    expect(reviewer.orgId).toBe(orgId);
    expect(requester.orgId).toBe(orgId);
    expect(reviewer.id).not.toBe(requester.id);

    const approver = requesterApp.getByRole('combobox', { name: '审批人' });
    await expect(approver).toBeVisible();
    await expect(approver.locator('option').filter({ hasText: reviewer.displayName })).toHaveCount(
      1,
    );
    await approver.selectOption(reviewer.id);
    await expect(approver).toHaveValue(reviewer.id);

    const approvalsPath = `/v1/orgs/${orgId}/approvals`;

    const submitApproval = async (draft: { draftId: string; payload: NightApprovalPayload }) => {
      await requesterApp.getByRole('button', { name: `查看放行草稿 ${draft.draftId}` }).click();
      await expect(requesterApp.getByRole('region', { name: '草稿详情' })).toContainText(
        draft.draftId,
      );
      const creating = waitForResponse(requesterPage, approvalsPath, 'POST');
      await requesterApp.getByRole('button', { name: '创建并提交审批' }).click();
      const createdResponse = await creating;
      expect(createdResponse.status()).toBe(201);
      const created = (await createdResponse.json()) as ApiApproval;
      expect(created).toMatchObject({
        kind: 'order_night_release',
        mode: 'any',
        sourceId: draft.draftId,
        sourceType: 'order_night_shipment',
        status: 'pending',
      });
      expect(created.isRequester).toBe(true);
      expect(created.requesterId).toBe(requester.id);
      expect(created.steps.map((step) => step.approverId)).toContain(reviewer.id);
      expect(created.payload).toEqual(draft.payload);
      await expect(
        requesterApp.getByText(`已提交真实本地审批 ${created.id}，状态：待审批`),
      ).toBeVisible();
      return created;
    };

    const approveInReviewerInbox = async (created: ApiApproval) => {
      const refreshing = waitForResponse(page, approvalsPath, 'GET');
      await reviewerApp.getByRole('button', { name: '刷新收件箱' }).click();
      const refreshed = await refreshing;
      expect(refreshed.status()).toBe(200);
      const inbox = (await refreshed.json()) as ApiApprovalList;
      const pending = inbox.items.find((item) => item.id === created.id);
      if (!pending) throw new Error(`Expected approval ${created.id} in the reviewer inbox.`);
      expect(pending).toMatchObject({
        canDecide: true,
        id: created.id,
        isRequester: false,
        requesterId: requester.id,
        sourceId: created.sourceId,
        status: 'pending',
      });
      const inboxItem = reviewerApp
        .getByRole('region', { name: '审批收件箱' })
        .getByRole('listitem')
        .filter({ hasText: created.title })
        .first();
      await expect(inboxItem).toBeVisible();
      await expect(inboxItem).toContainText(created.summary);
      await expect(inboxItem).toContainText(`来源 ${created.sourceId}`);
      const approving = waitForResponse(page, `${approvalsPath}/${created.id}/approve`, 'POST');
      await inboxItem.getByRole('button', { name: '批准' }).click();
      const approvedResponse = await approving;
      expect(approvedResponse.status()).toBe(200);
      const approved = (await approvedResponse.json()) as ApiApproval;
      expect(approved).toMatchObject({
        id: created.id,
        sourceId: created.sourceId,
        status: 'approved',
      });
      await expect(reviewerApp.getByText(`已批准审批 ${created.id}（已通过）`)).toBeVisible();
      return approved;
    };

    const readBackAndRelease = async (
      created: ApiApproval,
      draft: { draftId: string; payload: NightApprovalPayload },
    ) => {
      const reading = waitForResponse(requesterPage, `${approvalsPath}/${created.id}`, 'GET');
      await requesterApp.getByRole('button', { name: '读取审批结果' }).click();
      const readResponse = await reading;
      expect(readResponse.status()).toBe(200);
      const current = (await readResponse.json()) as ApiApproval;
      expect(current).toMatchObject({
        id: created.id,
        sourceId: draft.draftId,
        status: 'approved',
      });
      expect(current.payload).toEqual(draft.payload);
      const approvalPanel = requesterApp.getByRole('region', { name: '放行审批' });
      await expect(approvalPanel).toContainText(created.id);
      await expect(approvalPanel).toContainText('已通过');
      await expect(
        requesterApp.getByText(
          '审批已通过，且已读取并核对放行内容。可在本轮会话登记本地演练放行。',
        ),
      ).toBeVisible();
      await expect(releaseButton).toBeEnabled();
      await releaseButton.click();
      await expect(
        requesterApp.getByText(
          '已在本地登记演练放行。未调用 ERP、库存或支付接口；请保存订单工作台以保留记录。',
        ),
      ).toBeVisible();
      await expect(requesterApp.getByText(/本地演练放行已登记：/)).toBeVisible();
    };

    const firstApproval = await submitApproval(firstDraft);
    await approveInReviewerInbox(firstApproval);
    await readBackAndRelease(firstApproval, firstDraft);

    // While the first draft is released, its unapproved sibling stays locked.
    await requesterApp.getByRole('button', { name: `查看放行草稿 ${firstDraft.draftId}` }).click();
    await expect(requesterApp.getByText(/本地演练放行已登记：/)).toBeVisible();
    await requesterApp.getByRole('button', { name: `查看放行草稿 ${secondDraft.draftId}` }).click();
    await expect(releaseButton).toBeDisabled();
    await expect(requesterApp.getByText(unapprovedReason)).toBeVisible();
    await expect(requesterApp.getByText(/本地演练放行已登记：/)).toHaveCount(0);

    const secondApproval = await submitApproval(secondDraft);
    await approveInReviewerInbox(secondApproval);
    await readBackAndRelease(secondApproval, secondDraft);
    expect(firstApproval.id).not.toBe(secondApproval.id);

    const saving = waitForResponse(
      requesterPage,
      `/v1/orgs/${orgId}/apps/official-order-tracker/user-state`,
      'PUT',
    );
    await requesterApp.getByRole('button', { name: '保存订单工作台' }).click();
    const savedResponse = await saving;
    expect(savedResponse.status()).toBe(200);
    const saved = (await savedResponse.json()) as ApiOfficialAppUserState;
    const night = saved.data.night as NightOrderState | undefined;
    if (!night) throw new Error('Expected the saved night drill.');
    expect(night.fixtureId).toBe(firstDraft.payload.fixtureId);
    expect(
      night.drafts.map((draft) => ({
        eventId: draft.eventId,
        id: draft.id,
        sourceId: draft.sourceId,
      })),
    ).toEqual([
      {
        eventId: firstDraft.payload.eventId,
        id: firstDraft.draftId,
        sourceId: firstDraft.payload.sourceId,
      },
      {
        eventId: secondDraft.payload.eventId,
        id: secondDraft.draftId,
        sourceId: secondDraft.payload.sourceId,
      },
    ]);
    expect(night.approvals).toHaveLength(2);
    expect(night.approvals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          draftId: firstDraft.draftId,
          id: firstApproval.id,
          status: 'approved',
        }),
        expect.objectContaining({
          draftId: secondDraft.draftId,
          id: secondApproval.id,
          status: 'approved',
        }),
      ]),
    );
    expect(night.releases).toHaveLength(2);
    expect(night.releases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          approvalId: firstApproval.id,
          draftId: firstDraft.draftId,
          mode: 'local_drill_only',
        }),
        expect.objectContaining({
          approvalId: secondApproval.id,
          draftId: secondDraft.draftId,
          mode: 'local_drill_only',
        }),
      ]),
    );
    const firstRelease = night.releases.find((release) => release.draftId === firstDraft.draftId);
    const secondRelease = night.releases.find((release) => release.draftId === secondDraft.draftId);
    if (!firstRelease || !secondRelease) throw new Error('Expected one release per night draft.');
    expect(firstRelease.approvalId).not.toBe(secondRelease.approvalId);

    // Reload and reopen: each draft keeps its exact stable id, approval and release.
    await requesterPage.reload();
    await openFromLaunchpad(requesterPage, /^订单追踪助手 /);
    await requesterApp.getByRole('tab', { name: '夜间值守演练' }).click();
    await expect(requesterApp.getByRole('button', { name: /查看放行草稿/ })).toHaveCount(2);

    const verifyPersistedDraft = async (
      draft: { draftId: string; payload: NightApprovalPayload },
      approval: ApiApproval,
      otherApproval: ApiApproval,
      releaseAt: string,
    ) => {
      await requesterApp.getByRole('button', { name: `查看放行草稿 ${draft.draftId}` }).click();
      const detail = requesterApp.getByRole('region', { name: '草稿详情' });
      await expect(detail).toContainText(draft.draftId);
      await expect(detail).toContainText(`来源 ${draft.payload.sourceId}/${draft.payload.eventId}`);
      await expect(detail).toContainText(`夹具 ${draft.payload.fixtureId}`);
      const approvalPanel = requesterApp.getByRole('region', { name: '放行审批' });
      await expect(approvalPanel).toContainText(approval.id);
      await expect(approvalPanel).not.toContainText(otherApproval.id);
      await expect(approvalPanel).toContainText('已通过');
      const releaseText = requesterApp.getByText(/本地演练放行已登记：/);
      await expect(releaseText).toContainText(releaseAt);
      await expect(releaseText).toContainText('local_drill_only');
      const releaseButton = requesterApp.getByRole('button', {
        name: '登记演练放行（不执行外部作业）',
      });
      await expect(releaseButton).toBeDisabled();
      await expect(releaseButton).toHaveAttribute('title', '该草稿已在本地登记放行。');
      await expect(
        requesterApp.getByText('审批记录显示已通过；请先重新读取确认，放行登记才会解锁。'),
      ).toHaveCount(0);
    };

    await verifyPersistedDraft(firstDraft, firstApproval, secondApproval, firstRelease.at);
    await verifyPersistedDraft(secondDraft, secondApproval, firstApproval, secondRelease.at);
  } finally {
    await requesterContext.close();
  }
});
