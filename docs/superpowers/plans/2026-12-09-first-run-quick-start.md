# 首启引导改为单行轻入口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把桌面首启引导从「面板 + 标题 + 说明 + 三张卡片」换成一行「开始」标签加三个小图标入口。

**Architecture:** 只改 `FirstRunPicks` 组件的展示层和对应 CSS；打开/去详情/消失的行为、会话和目录数据都不变。旧的 `.first-run-pick*` 样式整块删除并换成 `.quick-start*`。

**Tech Stack:** React + TypeScript、Vitest + Testing Library、Playwright、纯 CSS（fluent.css）。

**Spec:** `docs/superpowers/specs/2026-12-09-first-run-quick-start-design.md`

## Global Constraints

- 可见文字只允许「开始」和三个应用名；不显示说明句、动作字、关闭按钮、管理员提示。
- 按钮可访问名称保持 `名称：操作（状态）`，`title` 为用途句。
- 颜色照问候区：标签 `rgba(255,255,255,.55)`、入口 `rgba(255,255,255,.88)`，都带与问候区一致的 `text-shadow`；桌面在两种主题下都是深色壁纸，不使用主题文字色。
- 点击已开通应用调用 `launchApp`；未开通调用 `openAppStoreDetail`；两种都先 `dismissFirstRun()`。
- 只改桌面首启引导，不碰快捷方式、右侧应用栏和 372px 左栏宽度。

## Review Focus

- 372px 左栏放不下三个入口时换行，不能缩字号或截断名称。
- 非管理员账号（viewer）看不到动作字后，可访问名称仍要说明「安装需管理员」。
- 已开通账号点击后直接打开应用，不出现应用市场窗口。
- 键盘 Tab 进入每个入口时焦点轮廓可见。
- 浅色桌面主题下文字对比度仍达到正文要求（4.5:1）。

---

### Task 1: 用单行入口替换首启卡片

**Files:**
- Modify: `apps/shell/src/shell/FirstRunPicks.tsx`
- Modify: `apps/shell/src/shell/fluent.css:964-1118`（基础样式）、`:1865-1918`（桌面主题覆盖）、`:2262-2272`（窄屏规则）
- Test: `apps/shell/src/shell/FirstRunPicks.test.tsx`
- Test: `tests/e2e/first-run-picks.spec.ts`

**Interfaces:**
- Consumes: `getApp`, `launchApp`, `openAppStoreDetail`, `dismissFirstRun`（现状不变）
- Produces: DOM 约定 `.quick-start`（section，`aria-label="首次使用推荐"`）、`.quick-start-label`（文字「开始」）、`.quick-start-links`（容器）、`.quick-start-link`（按钮，文本为应用名）

- [ ] **Step 1: 更新单元测试到新形态（先失败）**

改 `FirstRunPicks.test.tsx`：
- 保留并保持通过：点击 `/^会议纪要：打开/` 调用 `launchApp('official-meeting')` 且 `firstRunDismissed` 为 true；点击 `/^政策简报：去安装/` 写入 `appStoreTarget='official-policy-intelligence'`。
- 新增断言：`within(firstRunRegion()).queryByText('先做一件有用的事')` 为 null；`queryByRole('button', { name: '关闭首次使用推荐' })` 为 null；`queryByText('去安装')` 为 null。
- 修改 viewer 用例：不再断言可见的管理员提示文字；改为断言按钮名称匹配 `/^方案报价：查看详情/` 且可访问名称包含「安装需管理员」，点击后 `appStoreTarget='official-quote'`。
- 修改隐藏用例：加载中隐藏；把 `firstRunDismissed` 置 true 后隐藏（不再点关闭按钮）。

- [ ] **Step 2: 运行单测确认失败**

Run: `npm test --workspace @deos/shell -- FirstRunPicks`
Expected: FAIL（旧组件仍有标题、关闭按钮和管理员提示）

- [ ] **Step 3: 改组件**

`FirstRunPicks.tsx` 渲染为：

```tsx
<section className="quick-start" aria-label="首次使用推荐">
  <span className="quick-start-label">开始</span>
  <div className="quick-start-links">
    {picks.map((view) => (
      <button type="button" className="quick-start-link"
        aria-label={`${view.pick.label}：${view.action}（${hint}）`}
        title={view.pick.purpose} onClick={() => choose(view)}>
        <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
        <span>{view.pick.label}</span>
      </button>
    ))}
  </div>
</section>
```

删除 `X` 导入、头部/说明/关闭按钮、`needsAdmin` 与提示段落。保留 `actionFor`、`hintFor`、`choose`。

- [ ] **Step 4: 换 CSS**

删除 `.first-run-picks*` 全部规则（`:964-1118`、桌面主题覆盖、窄屏规则），新增：

```css
.quick-start { width: 100%; margin-top: 16px; display: grid; gap: 10px; text-align: left; pointer-events: auto; }
.quick-start-label {
  color: rgba(255, 255, 255, 0.55); font: 600 12px/1 var(--font-sans);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
}
.quick-start-links { display: flex; flex-wrap: wrap; gap: 10px 22px; }
.quick-start-link {
  display: inline-flex; align-items: center; gap: 7px;
  padding: 2px 0; border: 0; border-radius: 6px; background: none;
  color: rgba(255, 255, 255, 0.88); font: 500 13px/1 var(--font-sans);
  cursor: pointer; text-shadow: 0 1px 8px rgba(0, 0, 0, 0.45);
}
.quick-start-link:hover { color: #fff; }
.quick-start-link:focus-visible { outline: 2px solid var(--focus-ring, #9ec5ff); outline-offset: 2px; }
.quick-start-link svg { flex: 0 0 auto; }
```

- [ ] **Step 5: 更新 e2e 用例**

`tests/e2e/first-run-picks.spec.ts` 改为「三个入口排成一行」：
- `region` 可见，`getByRole('button')` 数量为 3；
- `region` 内可见「开始」标签；
- 每个按钮 `innerText` 依次为 `会议纪要`、`政策简报`、`方案报价`；
- 按钮内 `svg` 的 `stroke-width` 为 `1.8`；
- 三个按钮的 `boundingBox().y` 相同（±1px）；
- `region` 的 `boundingBox().height <= 80`；
- `region` 的计算样式 `backgroundColor` 为透明、`borderTopWidth` 为 `0px`；
- 点击第一个按钮后 `region` 从页面消失。

Run: `npx playwright test --config=playwright.config.ts tests/e2e/first-run-picks.spec.ts`
Expected: PASS

- [ ] **Step 6: 全量相关检查**

Run: `npm test --workspace @deos/shell -- FirstRunPicks DesktopSurface`
Run: `npm run lint`
Run: `npm run typecheck`
Expected: 全部通过（lint 仅剩 11 条既有警告）

- [ ] **Step 7: 视觉验证**

在运行中的 5173 实例上登录 `demo@deos.local` / `demo1234`，1440×900 截 `.quick-start` 局部图和整屏图；再把视口缩到 390px 宽截一张，确认换行不截断。图存 `%LOCALAPPDATA%/Temp/deos-quickstart/`。

- [ ] **Step 8: 提交**

```bash
git add apps/shell/src/shell/FirstRunPicks.tsx apps/shell/src/shell/fluent.css \
  apps/shell/src/shell/FirstRunPicks.test.tsx tests/e2e/first-run-picks.spec.ts \
  docs/superpowers/specs/2026-12-09-first-run-quick-start-design.md \
  docs/superpowers/plans/2026-12-09-first-run-quick-start.md
git commit -m "feat: reduce the first-run guide to one quiet row"
```
