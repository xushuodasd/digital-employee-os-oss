import { expect, test, type Page } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const workspace = {
  id: '00000000-0000-0000-0000-000000000010',
  orgId: demoUser.orgId,
  kind: 'personal',
  desiredState: 'stopped',
  observedState: 'stopped',
  generation: 1,
};

const plan = {
  id: '00000000-0000-0000-0000-000000000011',
  orgId: demoUser.orgId,
  ownerId: demoUser.id,
  workspaceId: workspace.id,
  skill: 'daily-brief',
  enabled: true,
  time: '09:00',
  timezone: 'Asia/Shanghai',
  spec: { topic: 'news' },
  nextRunAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const succeededRun = {
  id: '00000000-0000-0000-0000-000000000012',
  orgId: demoUser.orgId,
  ownerId: demoUser.id,
  workspaceId: workspace.id,
  skill: 'daily-brief',
  trigger: 'manual',
  status: 'succeeded',
  spec: { topic: 'news' },
  result: { path: 'agent-runs/00000000-0000-0000-0000-000000000012.md' },
  deliveryStatus: 'sent',
  attempts: 1,
  createdAt: '2026-12-02T01:00:00Z',
  startedAt: '2026-12-02T01:00:10Z',
  finishedAt: '2026-12-02T01:01:00Z',
  updatedAt: '2026-12-02T01:01:00Z',
};

type MockMessage = {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  createdAt: string;
  tool?: string;
  runId?: string;
  artifactPath?: string;
};

type MockConversation = {
  id: string;
  title: string;
  updatedAt: string;
  messages: MockMessage[];
  latestRun?: { id: string; status: string };
  directory?: string;
  archivedAt?: string | null;
  kind?: 'conversation' | 'personal_app_build';
};

test('converses from no plan, shows a tool result, and reopens to continue', async ({ page }) => {
  await mockControlPlane(page);

  const now = () => new Date().toISOString();
  const conversations = new Map<string, MockConversation>();
  const startKeys: string[] = [];
  const followupKeys: string[] = [];
  let plansRequested = false;

  await page.route('**/v1/orgs/*/workspaces', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 200, json: workspace });
      return;
    }
    await route.fulfill({ status: 200, json: { items: [workspace] } });
  });

  await page.route('**/v1/orgs/*/workspaces/*/agent/plans', async (route) => {
    plansRequested = true;
    await route.fulfill({ status: 200, json: { items: [plan] } });
  });

  await page.route('**/agent/runs**', async (route) => {
    await route.fulfill({ status: 200, json: { items: [succeededRun] } });
  });

  await page.route('**/agent/conversations**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (method === 'GET' && /\/agent\/conversations$/.test(path)) {
      const status = url.searchParams.get('status') ?? 'active';
      const items = [...conversations.values()]
        .filter((conversation) =>
          status === 'archived' ? Boolean(conversation.archivedAt) : !conversation.archivedAt,
        )
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
        .map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          updatedAt: conversation.updatedAt,
          directory: conversation.directory,
          archivedAt: conversation.archivedAt ?? undefined,
          kind: conversation.kind ?? 'conversation',
        }));
      await route.fulfill({ status: 200, json: { items } });
      return;
    }

    if (method === 'POST' && /\/agent\/conversations$/.test(path)) {
      const body = request.postDataJSON() as { message: string; directory?: string };
      startKeys.push(request.headers()['idempotency-key'] ?? '');
      const id = '00000000-0000-0000-0000-000000000101';
      const conversation: MockConversation = {
        id,
        title: body.message.split('\n')[0]?.slice(0, 24) || '新对话',
        updatedAt: now(),
        messages: [{ id: 'msg-user-1', role: 'user', content: body.message, createdAt: now() }],
        latestRun: { id: 'run-conv-1', status: 'running' },
        directory: body.directory ?? '',
        kind: 'conversation',
      };
      conversations.set(id, conversation);
      setTimeout(() => {
        conversation.messages.push({
          id: 'msg-tool-1',
          role: 'tool',
          tool: 'bids.search',
          content: '检索到 12 条标讯，其中 3 条高匹配。',
          createdAt: now(),
          runId: 'run-conv-1',
        });
        conversation.messages.push({
          id: 'msg-assistant-1',
          role: 'assistant',
          content: '本周新增 12 条标讯，已整理成简报。',
          createdAt: now(),
          runId: 'run-conv-1',
        });
        conversation.messages.push({
          id: 'msg-tool-2',
          role: 'tool',
          tool: 'workspace.write',
          content: '已生成简报',
          createdAt: now(),
          runId: 'run-conv-1',
          artifactPath: 'agent-runs/run-conv-1/brief.md',
        });
        conversation.latestRun = { id: 'run-conv-1', status: 'succeeded' };
        conversation.updatedAt = now();
      }, 600);
      await route.fulfill({ status: 202, json: { conversationId: id, runId: 'run-conv-1' } });
      return;
    }

    const messageMatch = path.match(/\/agent\/conversations\/([^/]+)\/messages$/);
    if (method === 'POST' && messageMatch) {
      const id = decodeURIComponent(messageMatch[1] ?? '');
      const conversation = conversations.get(id);
      if (!conversation) {
        await route.fulfill({
          status: 404,
          json: { code: 'CONVERSATION_NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
        });
        return;
      }
      const body = request.postDataJSON() as { message: string };
      followupKeys.push(request.headers()['idempotency-key'] ?? '');
      conversation.messages.push({
        id: `msg-user-${conversation.messages.length + 1}`,
        role: 'user',
        content: body.message,
        createdAt: now(),
      });
      const runId = `run-followup-${followupKeys.length}`;
      const askingForPlans = body.message === '查看我的计划和最近运行';
      conversation.latestRun = { id: runId, status: 'running' };
      conversation.updatedAt = now();
      setTimeout(() => {
        conversation.messages.push({
          id: `msg-result-${runId}`,
          role: askingForPlans ? 'tool' : 'assistant',
          tool: askingForPlans ? 'list_plans_and_runs' : undefined,
          content: askingForPlans ? '已读取当前工作区的计划与运行。' : '已补充风险提醒。',
          createdAt: now(),
          runId,
        });
        conversation.latestRun = { id: runId, status: 'succeeded' };
        conversation.updatedAt = now();
      }, 300);
      await route.fulfill({
        status: 202,
        json: { conversationId: id, runId },
      });
      return;
    }

    const detailMatch = path.match(/\/agent\/conversations\/([^/]+)$/);

    if (method === 'PATCH' && detailMatch) {
      const conversation = conversations.get(decodeURIComponent(detailMatch[1] ?? ''));
      if (!conversation) {
        await route.fulfill({
          status: 404,
          json: { code: 'CONVERSATION_NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
        });
        return;
      }
      const body = request.postDataJSON() as { archived?: boolean; directory?: string };
      if (body.archived !== undefined) {
        conversation.archivedAt = body.archived ? now() : null;
      }
      if (body.directory !== undefined) {
        conversation.directory = body.directory;
      }
      await route.fulfill({ status: 204 });
      return;
    }

    if (method === 'DELETE' && detailMatch) {
      conversations.delete(decodeURIComponent(detailMatch[1] ?? ''));
      await route.fulfill({ status: 204 });
      return;
    }

    if (method === 'GET' && detailMatch) {
      const conversation = conversations.get(decodeURIComponent(detailMatch[1] ?? ''));
      if (!conversation) {
        await route.fulfill({
          status: 404,
          json: { code: 'CONVERSATION_NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          id: conversation.id,
          title: conversation.title,
          messages: conversation.messages,
          latestRun: conversation.latestRun,
          directory: conversation.directory,
          kind: conversation.kind ?? 'conversation',
        },
      });
      return;
    }

    await route.fulfill({
      status: 404,
      json: { code: 'NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
    });
  });

  await seedSession(page);
  await page.goto('/console/os');

  await page.locator('.dock-launchpad').click({ force: true });
  const launchpad = page.getByRole('region', { name: '启动台' });
  await launchpad.getByRole('button', { name: /^七曜巡星 / }).click();

  const app = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  await expect(app).toBeVisible();
  await expect(app.getByRole('complementary', { name: '对话历史' })).toBeVisible();
  await expect(app.getByText('想完成什么？')).toBeVisible();
  await expect(app.getByRole('textbox', { name: '消息' })).toBeFocused();

  const composer = app.getByRole('textbox', { name: '消息' });
  await composer.fill('帮我把本周标讯整理成一份简报。');
  await composer.press('Shift+Enter');
  await composer.type('保存成文件。');
  await expect(composer).toHaveValue('帮我把本周标讯整理成一份简报。\n保存成文件。');
  expect(startKeys).toHaveLength(0);

  await composer.press('Enter');
  await expect(app.getByText('本周新增 12 条标讯，已整理成简报。')).toBeVisible({
    timeout: 10_000,
  });
  for (const name of ['制作应用', '对话产物', '计划与运行', '查看计划详情']) {
    await expect(app.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  const bidsToggle = app.getByRole('button', { name: '工具 · bids.search' });
  await expect(bidsToggle).toBeHidden();
  await app.getByText(/^执行记录/).click();
  await expect(bidsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(app.getByText('检索到 12 条标讯，其中 3 条高匹配。')).toBeHidden();
  await expect(app.getByRole('button', { name: '下载产物 brief.md' })).toBeVisible();
  await expect(app.getByText('已生成简报')).toBeHidden();
  await bidsToggle.click();
  await expect(app.getByText('检索到 12 条标讯，其中 3 条高匹配。')).toBeVisible();
  await app.getByRole('button', { name: '工具 · workspace.write' }).click();
  await expect(app.getByText('已生成简报')).toBeVisible();
  expect(startKeys).toHaveLength(1);
  expect(startKeys[0]?.length ?? 0).toBeGreaterThan(0);
  expect(plansRequested).toBe(false);

  await app.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(app).toBeHidden();

  await page.getByRole('button', { name: '打开七曜巡星' }).dblclick();
  const reopened = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  await expect(reopened.getByRole('heading', { name: /帮我把本周标讯/ })).toBeVisible();
  await expect(reopened.getByRole('complementary', { name: '对话历史' })).toBeVisible();
  const historyItem = reopened.getByRole('button', { name: /帮我把本周标讯/ });
  await expect(historyItem).toBeVisible();
  await expect(historyItem).toHaveAttribute('aria-current', 'true');
  await expect(reopened.getByText('本周新增 12 条标讯，已整理成简报。')).toBeVisible();

  const followupComposer = reopened.getByRole('textbox', { name: '消息' });
  await followupComposer.fill('再补充一条风险提醒。');
  await followupComposer.press('Enter');
  await expect(reopened.getByText('已补充风险提醒。')).toBeVisible({ timeout: 10_000 });
  expect(followupKeys).toHaveLength(1);
  expect(followupKeys[0]?.length ?? 0).toBeGreaterThan(0);

  await followupComposer.fill('查看我的计划和最近运行');
  await followupComposer.press('Enter');
  await reopened.getByRole('button', { name: '查看计划详情', exact: true }).click();
  await expect(reopened.getByText('已保存的计划')).toBeVisible();
  await expect(reopened.getByText('每日简报').first()).toBeVisible();
  expect(plansRequested).toBe(true);

  await reopened.getByRole('button', { name: '返回对话' }).click();
  await expect(reopened.getByRole('textbox', { name: '消息' })).toBeVisible();
});

test('reflows history and project artifacts without covering the composer', async ({ page }) => {
  const conversation = {
    id: 'brief',
    title: '周报与交付',
    updatedAt: '2026-12-02T01:00:00Z',
    messages: [
      {
        id: 'prompt',
        role: 'user',
        content: '整理本周的项目进展。',
        createdAt: '2026-12-02T01:00:00Z',
      },
      {
        id: 'result',
        role: 'assistant',
        content: '已整理项目进展，交付文件可以查看。',
        createdAt: '2026-12-02T01:00:00Z',
        artifactPath: 'agent-runs/周报.md',
      },
    ],
    latestRun: { id: 'inflight', status: 'running' },
  };
  await mockControlPlane(page);
  await seedSession(page);
  await page.route('**/v1/orgs/*/workspaces', (route) => route.fulfill({ json: workspace }));
  await page.route('**/agent/conversations**', (route) =>
    route.fulfill({ json: { items: [conversation] } }),
  );
  await page.route('**/agent/conversations/brief**', (route) =>
    route.fulfill({ json: conversation }),
  );
  await page.route('**/content?path=**', (route) =>
    route.fulfill({ contentType: 'text/markdown; charset=utf-8', body: '# 本周进展' }),
  );
  await page.goto('/console/os');
  await page.getByRole('button', { name: '打开七曜巡星' }).dblclick();
  const app = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  const history = app.getByRole('button', { name: '对话历史', exact: true });
  const composer = app.getByRole('textbox', { name: '消息' });
  const openArtifact = app.getByRole('button', { name: '打开产物 周报.md' });
  await expect(app.getByRole('complementary', { name: '对话历史' })).toBeVisible();
  await expect(app.getByText('巡星正在处理这条消息…')).toBeVisible();
  await expect(openArtifact).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('xunxing-desktop.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await history.click();
  const selected = app.getByRole('button', { name: /周报与交付/ });
  await expect(selected).toBeFocused();
  await selected.press('Escape');
  await expect(history).toBeFocused();
  await composer.fill('等待运行结束后补充细节。');
  await openArtifact.click();
  const preview = app.getByRole('region', { name: '文件预览 周报.md' });
  await expect(preview.getByRole('heading', { name: '本周进展' })).toBeVisible();
  await expect(preview.getByRole('button', { name: '关闭预览' })).toBeFocused();
  await composer.click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('等待运行结束后补充细节。');
  await page.screenshot({ path: test.info().outputPath('xunxing-narrow.png') });
  await composer.press('Escape');
  await expect(preview).toBeHidden();
  await expect(openArtifact).toBeFocused();
});

test('archives, restores, deletes, and starts a session in a chosen folder', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);

  const now = () => new Date().toISOString();
  const conversations = new Map<string, MockConversation>();
  const creates: Array<{ message: string; directory?: string }> = [];
  let nextId = 1;

  await page.route('**/v1/orgs/*/workspaces', (route) =>
    route.fulfill({
      json: route.request().method() === 'POST' ? workspace : { items: [workspace] },
    }),
  );

  await page.route('**/agent/conversations**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (method === 'GET' && /\/agent\/conversations$/.test(path)) {
      const status = url.searchParams.get('status') ?? 'active';
      const items = [...conversations.values()]
        .filter((conversation) =>
          status === 'archived' ? Boolean(conversation.archivedAt) : !conversation.archivedAt,
        )
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
        .map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          updatedAt: conversation.updatedAt,
          directory: conversation.directory,
          archivedAt: conversation.archivedAt ?? undefined,
          kind: conversation.kind ?? 'conversation',
        }));
      await route.fulfill({ status: 200, json: { items } });
      return;
    }

    if (method === 'POST' && /\/agent\/conversations$/.test(path)) {
      const body = request.postDataJSON() as { message: string; directory?: string };
      creates.push(body);
      const id = `00000000-0000-0000-0000-00000000020${nextId++}`;
      const conversation: MockConversation = {
        id,
        title: body.message.split('\n')[0]?.slice(0, 24) || '新对话',
        updatedAt: now(),
        directory: body.directory ?? '',
        kind: 'conversation',
        messages: [
          { id: `msg-${id}`, role: 'user', content: body.message, createdAt: now() },
          {
            id: `msg-${id}-reply`,
            role: 'assistant',
            content: '已按目录整理。',
            createdAt: now(),
          },
        ],
        latestRun: { id: `run-${id}`, status: 'succeeded' },
      };
      conversations.set(id, conversation);
      await route.fulfill({ status: 202, json: { conversationId: id, runId: `run-${id}` } });
      return;
    }

    const detailMatch = path.match(/\/agent\/conversations\/([^/]+)$/);

    if (method === 'PATCH' && detailMatch) {
      const conversation = conversations.get(decodeURIComponent(detailMatch[1] ?? ''));
      if (conversation) {
        const body = request.postDataJSON() as { archived?: boolean; directory?: string };
        if (body.archived !== undefined) {
          conversation.archivedAt = body.archived ? now() : null;
        }
        if (body.directory !== undefined) {
          conversation.directory = body.directory;
        }
      }
      await route.fulfill({ status: 204 });
      return;
    }

    if (method === 'DELETE' && detailMatch) {
      conversations.delete(decodeURIComponent(detailMatch[1] ?? ''));
      await route.fulfill({ status: 204 });
      return;
    }

    if (method === 'GET' && detailMatch) {
      const conversation = conversations.get(decodeURIComponent(detailMatch[1] ?? ''));
      if (!conversation) {
        await route.fulfill({
          status: 404,
          json: { code: 'CONVERSATION_NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          id: conversation.id,
          title: conversation.title,
          messages: conversation.messages,
          latestRun: conversation.latestRun,
          directory: conversation.directory,
          kind: conversation.kind ?? 'conversation',
        },
      });
      return;
    }

    await route.fulfill({
      status: 404,
      json: { code: 'NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
    });
  });

  await page.route('**/files**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/files')) {
      const path = url.searchParams.get('path') ?? '';
      const items =
        path === 'projects'
          ? [{ name: '账本', path: 'projects/账本', isDir: true, size: 0 }]
          : path === ''
            ? [{ name: 'projects', path: 'projects', isDir: true, size: 0 }]
            : [];
      await route.fulfill({ status: 200, json: { items } });
      return;
    }
    if (request.method() === 'POST' && url.pathname.endsWith('/files/mkdir')) {
      await route.fulfill({ status: 204 });
      return;
    }
    await route.fulfill({
      status: 404,
      json: { code: 'NOT_FOUND', message: 'not found', traceId: 'e2e-xunxing' },
    });
  });

  await page.goto('/console/os');
  await page.getByRole('button', { name: '打开七曜巡星' }).dblclick();
  const app = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  const composer = app.getByRole('textbox', { name: '消息' });
  const composerDock = app.locator('.xunxing-composer-dock');
  await expect(composer).toBeVisible();

  // 1. Choose projects/账本 in the picker, then create the session there.
  await composerDock.getByRole('button', { name: '工作目录：工作区根目录' }).click();
  const picker = app.getByRole('dialog', { name: '选择工作目录' });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'projects' }).click();
  await picker.getByRole('button', { name: '账本' }).click();
  await picker.getByRole('button', { name: '选择当前目录' }).click();
  await expect(picker).toBeHidden();
  await expect(composerDock.getByRole('button', { name: '工作目录：账本' })).toBeVisible();

  await composer.fill('整理账本里的收支。');
  await composer.press('Enter');
  await expect(app.getByText('已按目录整理。')).toBeVisible();
  expect(creates).toHaveLength(1);
  expect(creates[0]?.directory).toBe('projects/账本');

  const sessionRow = () =>
    app.locator('.xunxing-session-row').filter({ hasText: '整理账本里的收支。' });

  // 2. Archive hides the row from the active list; restore brings it back.
  await sessionRow().getByRole('button', { name: '会话操作' }).click();
  await app.getByRole('menuitem', { name: '归档' }).click();
  await expect(sessionRow()).toHaveCount(0);

  await app.locator('.xunxing-archived-toggle').click();
  const archived = app.locator('.xunxing-archived');
  const archivedRow = archived
    .locator('.xunxing-session-row')
    .filter({ hasText: '整理账本里的收支。' });
  await expect(archivedRow).toBeVisible();

  await archivedRow.getByRole('button', { name: '会话操作' }).click();
  await app.getByRole('menuitem', { name: '恢复' }).click();
  await expect(archived.getByText('还没有归档会话')).toBeVisible();
  await expect(sessionRow()).toBeVisible();

  // 3. Delete removes the row from every list after inline confirmation.
  await sessionRow().getByRole('button', { name: '会话操作' }).click();
  await app.getByRole('menuitem', { name: '删除…' }).click();
  await expect(app.getByText('删除后不可恢复')).toBeVisible();
  await app.getByRole('menuitem', { name: '删除', exact: true }).click();
  await expect(sessionRow()).toHaveCount(0);

  // 4. The narrow layout turns the sidebar into a closable drawer without
  //    overflowing the viewport horizontally.
  await page.setViewportSize({ width: 390, height: 844 });
  const sidebar = app.getByRole('complementary', { name: '对话历史' });
  await expect(sidebar).toBeHidden();
  await app.getByRole('button', { name: '对话历史', exact: true }).click();
  await expect(sidebar).toBeVisible();
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
  await app.getByRole('button', { name: '关闭对话历史' }).click();
  await expect(sidebar).toBeHidden();
});

async function openEmptyXunxing(page: Page) {
  await mockControlPlane(page);
  await seedSession(page);
  await page.route('**/v1/orgs/*/workspaces', (route) => route.fulfill({ json: workspace }));
  await page.route('**/agent/conversations**', (route) => route.fulfill({ json: { items: [] } }));
  await page.goto('/console/os');
  await page.getByRole('button', { name: '打开七曜巡星' }).dblclick();
  const app = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  await expect(app.getByRole('textbox', { name: '消息' })).toBeVisible();
  return app;
}

test('keeps the dark window frame on the light desktop theme', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.route('**/v1/orgs/*/workspaces', (route) => route.fulfill({ json: workspace }));
  await page.route('**/agent/conversations**', (route) => route.fulfill({ json: { items: [] } }));
  await page.goto('/console/os');

  await page.getByRole('button', { name: '账户菜单' }).click();
  await page.getByRole('group', { name: '外观' }).getByRole('button', { name: '浅色' }).click();
  await expect(page.locator('.desktop')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '打开七曜巡星' }).dblclick();
  const app = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  await expect(app.locator('.xunxing-app')).toBeVisible();

  // The light shell's ink border over a white window reads as a white hairline around
  // the dark app; the frame and the content seam use dark-composited lines instead.
  await expect(app).toHaveCSS('border-top-color', 'rgba(186, 201, 221, 0.14)');
  await expect(app).toHaveCSS('background-color', 'rgb(4, 11, 27)');
  await expect(app.locator('.window-content')).toHaveCSS(
    'border-top-color',
    'rgba(186, 201, 221, 0.12)',
  );
});

test('moves, resizes, and snaps the focused titlebar in the OS workbench', async ({ page }) => {
  const app = await openEmptyXunxing(page);
  const title = app.locator('.window-titlebar');
  const floating = (await app.boundingBox())!;
  await title.press('Alt+Shift+ArrowLeft');
  await expect.poll(async () => (await app.boundingBox())!.width).toBeLessThan(floating.width);
  const resized = (await app.boundingBox())!;
  await expect(title).toBeFocused();
  await title.press('Alt+ArrowLeft');
  await expect.poll(async () => (await app.boundingBox())!.x).toBe(0);
  const left = (await app.boundingBox())!;
  const grabX = left.x + left.width / 3;
  const grabY = left.y + 19;
  await page.mouse.click(grabX, grabY);
  await expect.poll(async () => (await app.boundingBox())!.width).toBe(left.width);
  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.mouse.move(1438, 155, { steps: 14 });
  await expect(page.locator('.snap-preview--right')).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await app.boundingBox())!.x).toBeGreaterThan(700);
  await title.press('Alt+ArrowUp');
  await expect(app).toHaveAttribute('data-maximized', 'true');
  await title.press('Alt+ArrowDown');
  await expect(app).toHaveAttribute('data-maximized', 'false');
  await expect.poll(async () => (await app.boundingBox())!.width).toBe(resized.width);
  await expect(title).toBeFocused();
});

test('keeps floating titlebar controls in reach near the right edge', async ({ page }) => {
  const app = await openEmptyXunxing(page);
  const bounds = (await app.boundingBox())!;
  await page.mouse.move(bounds.x + 42, bounds.y + 20);
  await page.mouse.down();
  await page.mouse.move(1425, 160, { steps: 12 });
  await page.mouse.up();
  await expect(app).not.toHaveAttribute('data-snapped', /.+/);
  const close = app.getByRole('button', { name: '关闭', exact: true });
  const controlBounds = (await close.boundingBox())!;
  expect(controlBounds.x + controlBounds.width).toBeLessThanOrEqual(1440);
  await close.click();
  await expect(app).toBeHidden();
});

test('restores the moved and resized floating geometry after snapping again', async ({ page }) => {
  const app = await openEmptyXunxing(page);
  const title = app.locator('.window-titlebar');
  const before = (await app.boundingBox())!;
  await title.press('Alt+ArrowLeft');
  const snapped = (await app.boundingBox())!;
  await page.mouse.move(snapped.x + 130, snapped.y + 20);
  await page.mouse.down();
  await page.mouse.move(550, 220, { steps: 14 });
  await page.mouse.up();
  await expect(app).not.toHaveAttribute('data-snapped', /.+/);
  await title.press('Alt+Shift+ArrowLeft');
  const edited = (await app.boundingBox())!;
  expect(edited.x).not.toBe(before.x);
  expect(edited.width).toBeLessThan(before.width);
  await title.press('Alt+ArrowLeft');
  await title.press('Alt+ArrowDown');
  expect(await app.boundingBox()).toEqual(edited);
});

test('keeps repeated snap shortcuts on the focused titlebar', async ({ page }) => {
  const app = await openEmptyXunxing(page);
  const title = app.locator('.window-titlebar');
  await title.press('Alt+ArrowLeft');
  await expect(app).toHaveAttribute('data-snapped', 'left');
  await page.evaluate(() => {
    window.addEventListener('keydown', (event) => {
      if (event.altKey && event.key === 'ArrowLeft') {
        document.body.dataset.altLeftPrevented = String(event.defaultPrevented);
      }
    });
  });
  await title.press('Alt+ArrowLeft');
  await expect(page.locator('body')).toHaveAttribute('data-alt-left-prevented', 'true', {
    timeout: 1500,
  });
  await expect(app).toHaveAttribute('data-snapped', 'left');
});
