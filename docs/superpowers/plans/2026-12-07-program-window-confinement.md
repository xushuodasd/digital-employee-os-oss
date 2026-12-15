# 个人程序窗口约束实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让巡星生成的个人程序只在 WebOS 窗口内打开，应用内容不能跳转到客户机浏览器。

**Architecture:** 删除前端的新标签打开路径，只保留现有的隔离来源 iframe 窗口；服务端给程序响应加 CSP `sandbox` 作为第二道约束；更新单测和真实工作区验收用例。

**Tech Stack:** React 19 + TypeScript + Vitest（`apps/shell`）、Go `net/http` + `httptest`（`apps/control-plane`）、Playwright/Node 验收脚本（`tests/formal-workspace`）。

**Spec:** `docs/superpowers/specs/2026-12-07-program-window-confinement-design.md`

## Global Constraints

- 产品界面不再提供「打开程序/预览程序」的新标签路径。
- 窗口模式继续使用现有的 `sandbox="allow-forms allow-scripts allow-same-origin"`，不得增加 `allow-popups`、`allow-top-navigation`、`allow-top-navigation-by-user-activation`。
- 程序响应新增 `sandbox allow-forms allow-scripts allow-same-origin`，`frame-ancestors` 保持现状。
- 未配置窗口来源时返回失败提示，不退回浏览器标签。
- 不修改应用自身的同源导航，不修改「网页」阅读器的「在系统浏览器打开」按钮。
- 不新增第三方依赖。

## Review Focus

- 点击打开程序时，浏览器不会新增 page/window。
- 应用内 `target="_blank"`、`window.open`、`top.location` 不产生新页面或顶层跳转。
- 未配置窗口来源的部署显示明确错误，不打开标签页。
- 刷新或恢复桌面后，程序窗口重新取得会话并继续可用。
- 记录型应用、应用市场和已有窗口行为不受影响。

---

### Task 1: 删除个人程序的新标签打开路径

**Files:**
- Modify: `apps/shell/src/personal-apps/PersonalAppsHost.tsx`
- Test: `apps/shell/src/personal-apps/PersonalAppsHost.test.tsx`

**Interfaces:**
- Consumes: `useDesktopStore.getState().openApp('personal-program', { appId, versionId, name, preview })`（已存在）。
- Produces: `PersonalProgramVersion` 只渲染「在窗口打开」或「在窗口预览」按钮，不再调用 `window.open`。

- [ ] **Step 1: 改写失败测试**

把 `opens owned program preview and release through isolated sessions` 改为断言窗口路径，并断言不再有独立页面按钮：

```tsx
it('opens owned program preview and release only in desktop windows', async () => {
  // 复用原用例的 session、fetch stub 和 definition。
  render(<PersonalAppsHost />);
  fireEvent.click(await screen.findByRole('button', { name: definition.title }));

  expect(screen.queryByRole('button', { name: '预览程序' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '打开程序' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '在窗口预览' }));
  expect(useDesktopStore.getState().windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        appId: 'personal-program',
        personalProgram: expect.objectContaining({
          appId: 'program-1', versionId: 'v-1', preview: true,
        }),
      }),
    ]),
  );

  fireEvent.click(await screen.findByRole('button', { name: '添加到我的应用' }));
  fireEvent.click(await screen.findByRole('button', { name: '在窗口打开' }));
  expect(useDesktopStore.getState().windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        appId: 'personal-program',
        personalProgram: expect.objectContaining({
          appId: 'program-1', versionId: 'v-1', preview: false,
        }),
      }),
    ]),
  );
  expect(window.open).not.toHaveBeenCalled();
});
```

同时在 `afterEach` 里调用 `useDesktopStore.getState().resetDesktop()`，并删除原用例里的 `open` stub。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test --workspace @deos/shell -- --run src/personal-apps/PersonalAppsHost.test.tsx`

Expected: FAIL，仍能找到「预览程序/打开程序」按钮，或 `window.open` 未被断言为未调用。

- [ ] **Step 3: 删除新标签实现**

在 `PersonalAppsHost.tsx` 中：

- 删除 `PersonalProgramVersion` 里的 `openProgram` 函数、`opening` / `openError` state，以及依赖它们的渲染。
- 删除「打开程序/预览程序」按钮。
- 保留「在窗口打开/预览」按钮和 `previewAction` 按钮。
- 保留 `useDesktopStore` 的 import。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test --workspace @deos/shell -- --run src/personal-apps/PersonalAppsHost.test.tsx`

Expected: PASS，包括窗口 iframe 用例。

- [ ] **Step 5: 提交**

```bash
git add apps/shell/src/personal-apps/PersonalAppsHost.tsx apps/shell/src/personal-apps/PersonalAppsHost.test.tsx
git commit -m "$(cat <<'EOF'
fix: open personal programs only in desktop windows

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: 给个人程序响应加 CSP sandbox

**Files:**
- Modify: `apps/control-plane/internal/httpapi/workspace_web.go`
- Test: `apps/control-plane/internal/httpapi/personal_program_web_test.go`

**Interfaces:**
- Consumes: `personalProgramBasePolicy` 和 `personalProgramContentSecurityPolicy`（同文件）。
- Produces: 程序响应 CSP 含 `sandbox allow-forms allow-scripts allow-same-origin;`。

- [ ] **Step 1: 写失败测试**

在 `personal_program_web_test.go` 加一个断言：

```go
func TestPersonalProgramCSPBlocksTopLevelNavigation(t *testing.T) {
	for _, policy := range []string{personalProgramContentSecurityPolicy, personalProgramBasePolicy + "https://ws-test.localhost"} {
		if !strings.Contains(policy, "sandbox allow-forms allow-scripts allow-same-origin") {
			t.Fatalf("program policy must sandbox popups and top navigation: %q", policy)
		}
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestPersonalProgramCSPBlocksTopLevelNavigation`

Expected: FAIL，policy 不含 `sandbox`。

- [ ] **Step 3: 修改 CSP 常量**

在 `personalProgramBasePolicy` 中加入：

```
sandbox allow-forms allow-scripts allow-same-origin;
```

保持 `frame-ancestors` 拼接方式不变。`sandbox` 放在 `default-src` 之前或之后均可，但必须与现有指令用分号和空格分隔。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/httpapi -run 'TestPersonalProgram|TestWorkspaceWeb'`

Expected: PASS，现有 CSP 断言随常量更新。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/httpapi/workspace_web.go apps/control-plane/internal/httpapi/personal_program_web_test.go
git commit -m "$(cat <<'EOF'
fix: sandbox personal program responses

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: 更新真实工作区验收用例

**Files:**
- Modify: `tests/formal-workspace/access-and-program-switch.test.mjs`
- Modify: `tests/formal-workspace/xunxing-ledger.spec.ts`

**Interfaces:**
- Consumes: 现有的 `verifyProgramWindows`、`requestFromProgramHost`、窗口打开流程。
- Produces: 两个用例都只走窗口路径，不再等待 popup；`xunxing-ledger.spec.ts` 的 `openProgram` 返回窗口内的 frame 和对话框定位器。

- [ ] **Step 1: 删除 popup 断言**

在 `verifyProgramWindows` 中删除：

```js
const opened = page.waitForEvent('popup');
await catalog.getByRole('button', { name: '打开程序' }).click();
const popup = await opened;
await expect(popup.getByRole('status')).toHaveText('version-one-record', { timeout: 25_000 });
```

改为断言按钮不存在：

```js
assert.equal(await catalog.getByRole('button', { name: '打开程序' }).count(), 0);
assert.equal(await catalog.getByRole('button', { name: '预览程序' }).count(), 0);
```

退出登录后的吊销检查改为使用已有的 `requestFromProgramHost`：

```js
assert.equal(deniedFrame.status(), 401, 'logout revoked the earlier window credential');
```

删除 `popup.reload()` 的 `waitFor` 块；保留 `requestFromProgramHost` 的 401 断言。

- [ ] **Step 2: 更新诊断文案**

把 `t.diagnostic('Chrome verified isolated preview writes, publish, popup, ...')` 中的 `popup` 改为 `window-only open`。

- [ ] **Step 3: 把 xunxing-ledger 用例改为窗口模式**

`tests/formal-workspace/xunxing-ledger.spec.ts` 的 `openProgram` 仍在点「打开程序/预览程序」并等待 `popup`，Task 1 后必然失败。改写为：

```ts
async function openProgram(page: Page, host: Locator, version: string, preview = false) {
  const [session] = await Promise.all([
    browserResponse(page, 'POST', `${version}/web-session`),
    host.getByRole('button', { name: preview ? '在窗口预览' : '在窗口打开', exact: true }).click(),
  ]);
  expect(session.status(), 'create an isolated Linux app session').toBe(201);
  expect(session.request().postDataJSON()).toEqual({ preview, mode: 'window' });
  const { origin } = (await session.json()) as ApiWorkspaceWebSession;
  expect(origin).toMatch(appOrigin);
  const program = page.getByRole('dialog', { name: title, exact: true });
  const frame = program.frameLocator(`iframe[title="${title}"]`);
  await expect(frame.getByRole('heading', { name: title, exact: true })).toBeVisible();
  return { frame, program, origin };
}
```

调用点同步调整：

- `popup.close()` → `program.getByRole('button', { name: '关闭' }).click()`。
- `ledgerForm(popup)` / `assertSaved(popup, note)` → 传 `frame`。
- `popup.reload()` → `page.reload()`，再等待 `dialog` 和 iframe 恢复后重新取 `frame`。
- `popup.setViewportSize({ width: 390, height: 850 })` → `page.setViewportSize(...)`。
- `popup.evaluate(...)` → `frame.locator('body').evaluate(...)`。

- [ ] **Step 4: 运行语法检查**

Run: `node --check tests/formal-workspace/access-and-program-switch.test.mjs`

Expected: 无输出，退出码 0。

- [ ] **Step 5: 运行真实工作区用例（有环境时）**

Run: `npm run test:e2e:formal-workspace`

Run: `npm run test:xunxing-ledger`

Expected: 通过。没有本地 Linux 工作区环境时记录为待验，并在交付说明中注明。

- [ ] **Step 6: 提交**

```bash
git add tests/formal-workspace/access-and-program-switch.test.mjs tests/formal-workspace/xunxing-ledger.spec.ts
git commit -m "$(cat <<'EOF'
test: verify personal programs stay in desktop windows

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: 更新文档

**Files:**
- Modify: `docs/qiyao-xunxing-personal-apps.md`
- Modify: `docs/development.md:9`

**Interfaces:**
- Consumes: 新的窗口-only 行为和 CSP 约束。
- Produces: 文档不再把「独立网页打开」写成用户入口。

- [ ] **Step 1: 更新个人应用文档**

把「「预览程序」和「打开程序」在独立网页打开对应版本，也可以选择「在窗口预览」或「在窗口打开」」改为：

```
个人程序只在 WebOS 窗口内预览和打开，不提供浏览器标签入口。窗口使用隔离来源和短时票据；应用内容不能打开新窗口或顶层跳转。部署未配置 PERSONAL_PROGRAM_FRAME_ORIGIN 时提示「部署未开放程序窗口」。
```

- [ ] **Step 2: 更新任务索引**

在 `docs/development.md` 的个人应用行补充「窗口-only」验收说明，链接到本计划和设计文档。

- [ ] **Step 3: 检查链接**

Run: `npm run check:docs`

Expected: PASS。

- [ ] **Step 4: 提交**

```bash
git add docs/qiyao-xunxing-personal-apps.md docs/development.md docs/superpowers/plans/2026-12-07-program-window-confinement.md docs/superpowers/specs/2026-12-07-program-window-confinement-design.md
git commit -m "$(cat <<'EOF'
docs: describe window-only personal programs

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## 完成检查

- [ ] `npm test --workspace @deos/shell -- --run src/personal-apps/PersonalAppsHost.test.tsx`
- [ ] `go -C apps/control-plane test ./internal/httpapi -run 'TestPersonalProgram|TestWorkspaceWeb'`
- [ ] `npm run typecheck`
- [ ] `npm run lint`
- [ ] `npm run check:docs`
- [ ] 有环境时运行 `npm run test:e2e:formal-workspace`
