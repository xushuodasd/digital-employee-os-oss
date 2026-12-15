# 曜石玻璃外壳实施计划

> **状态（2026-12-05）：** 全部任务已完成，最终提交 `d5068b6`，已快进合入本地 `main` 并复验。验收记录见[开发日志](../../development.md#2026-12-05-曜石玻璃外壳)。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 OS 工作台（`/console/os`）的外壳换成「曜石玻璃」暗色设计，并让桌面首屏显示在岗数字员工。

**Architecture:** 外壳逻辑不动，只改 `apps/shell/src/shell/` 下的样式与少量标记：重写 `fluent.css` 的令牌与外壳规则、在 `FluentTaskbar.tsx` 和 `DesktopSurface.tsx` 里加几个包裹元素和分隔线、新增一个读取现有员工与任务接口的 `DesktopRoster.tsx`。窗口保持不做背景模糊（沿用现有性能决定），玻璃模糊只用在任务栏、面板和桌面卡片上。

**Tech Stack:** React 19、TypeScript、Vite、Vitest、Playwright、lucide-react（不新增依赖）。

**Spec:** `docs/superpowers/specs/2026-12-05-obsidian-glass-shell-design.md`（视觉参考：`docs/superpowers/mockups/2026-12-05-obsidian-glass-shell.html`）

## Global Constraints

- 分支 `feat/obsidian-glass-shell`，基线为本地 `main` 的 `fbbce7a`。每个任务单独提交，提交信息用英文祈使句，结尾加 `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`。
- 不新增依赖，不改后端接口和 `packages/contracts/openapi/`。
- 所有新 CSS 规则都写在 `fluent.css` 的「内部桌面」作用域下，即 `.desktop:not(.system-workspace)`，不得影响 `.desktop.system-workspace`。
- 不得改动或删除以下选择器、角色和名称（自动化依赖）：`.desktop`、`.desktop-surface`、`.desktop-shortcuts-grid`、`.desktop-shortcut`、`.windows-layer`、`.window`、`.window--active`、`.window-titlebar`、`.window-title`、`.window-content`、`.window-controls`、`.traffic-light`、`.traffic-light--close|minimize|zoom`、`.dock`、`.dock-launchpad`、`.taskbar`、`.taskbar-btn`、`.taskbar-app`、`.taskbar-app-active`、`.launchpad`、`.launchpad-inner`、`.launchpad-app`、`.launchpad-icon`、`.launchpad-name`、`.popover-backdrop`、`.notification-panel`、`.fluent-notification-panel`、`.notification-list`、`.notification-item`、`.notification-close`、`.account-menu`、`.fluent-account-panel`、`.command-palette`、`.snap-preview`、`.resize-handle`；窗口 `role="dialog"` 与 `aria-label`；`导航 任务栏`、`区域 启动台`、`区域 通知中心`、`区域 运行详情`、`区域 账户菜单`、`导航 桌面快捷方式`；按钮名称 `启动台`、`通知`、`账户菜单`、`最小化`、`最大化`、`还原`、`关闭`。
- 快捷方式按钮保留 `aria-label="打开{应用名}"`、类名 `is-selected` / `is-dragging`，以及拖动、选中、双击打开、Enter/Space 打开的行为。
- 窗口不使用 `backdrop-filter`（`tests/performance/desktop.perf.spec.ts` 对标题栏拖动有预算）。
- 界面文案为简体中文。数字与时间用 `var(--font-num)`。
- 改动过的文件在提交前运行 `npx prettier --write <文件>`。
- 基线状态：`npm run typecheck` 通过；`npm run test:web` 有 3 个既有失败，都在 `src/App.test.tsx` 的「keeps mapping edits when leaving or traversing back …」用例里，与外壳无关，不得增加。
- 视觉验收统一用临时脚本 `tests/e2e/zz-visual.spec.ts`（基线已建好，截图输出到 `.claude/tmp/shots/`）：`npx playwright test tests/e2e/zz-visual.spec.ts --config=playwright.config.ts`。这个文件是临时工具，任务 6 删除，不提交。

### 令牌取值

`fluent.css` 顶部 `.desktop`（亮色）与 `.desktop[data-theme='dark']`（暗色，默认）的取值按下表改写，变量名保持不变，另加新变量。

| 变量 | 暗色 | 亮色 |
| --- | --- | --- |
| `--fluent-bg-primary`（窗口实体表面） | `#0f131b` | `#ffffff` |
| `--fluent-bg-secondary`（玻璃） | `rgba(19, 23, 32, 0.62)` | `rgba(255, 255, 255, 0.72)` |
| `--fluent-bg-tertiary`（悬浮、控件底） | `rgba(255, 255, 255, 0.05)` | `rgba(15, 23, 42, 0.05)` |
| `--fluent-bg-panel`（新，浓玻璃） | `rgba(15, 19, 27, 0.8)` | `rgba(255, 255, 255, 0.88)` |
| `--fluent-text-primary` | `#e8edf5` | `#13233b` |
| `--fluent-text-secondary` | `#9aa6b8` | `#4b607b` |
| `--fluent-text-tertiary` | `#6c7890` | `#7185a2` |
| `--fluent-accent` | `#a9cdff` | `#244a75` |
| `--fluent-accent-ink`（新，强调色上的文字） | `#0b1320` | `#ffffff` |
| `--fluent-accent-soft` | `rgba(169, 205, 255, 0.14)` | `rgba(36, 74, 117, 0.12)` |
| `--fluent-border` | `rgba(255, 255, 255, 0.075)` | `rgba(15, 23, 42, 0.1)` |
| `--fluent-border-strong`（新） | `rgba(255, 255, 255, 0.15)` | `rgba(15, 23, 42, 0.2)` |
| `--og-jade`（新） | `#7fe3c4` | `#216b3b` |
| `--og-amber`（新） | `#ffc98a` | `#954500` |
| `--og-rose`（新） | `#ff9dab` | `#a82c36` |
| `--og-violet`（新） | `#cdbdff` | `#5b46b8` |

- 圆角：`--fluent-radius-sm: 8px`、`--fluent-radius-md: 12px`、`--fluent-radius-lg: 14px`（窗口）、`--fluent-radius-xl: 22px`（任务栏与面板）。
- 模糊：`--fluent-blur-sm: 8px`、`--fluent-blur-md: 12px`、`--fluent-blur-lg: 30px`。
- `--font-num: 'Bahnschrift', 'DIN Alternate', 'Segoe UI Variable Display', 'Segoe UI', sans-serif`，定义在 `.desktop` 上。
- 低性能模式 `.desktop[data-perf='low']`：三个模糊值归零；`--fluent-bg-secondary` 暗色 `#12161f` / 亮色 `#f6f8fb`；`--fluent-bg-panel` 暗色 `#0f131b` / 亮色 `#ffffff`。

## Review Focus

- **≤640px 与 ≤360px 窄屏**：任务栏紧凑规则、桌面两列堆叠、启动台列数、通知面板宽度。验收：视觉脚本的 `06-mobile.png`，以及现有 e2e 不回归。
- **壁纸按钮没有图片时**：曜石壁纸不带 `background-image`，否则 `url("")` 会请求页面自身。测试：任务 1 的 `wallpapers.test.ts`。
- **亮色主题**：结构改动后亮色仍可读。验收：任务 3 扩展视觉脚本，拍 `07-light.png`。
- **低性能模式**：模糊关闭后面板不透明且文字可读。验收：任务 3 拍 `08-lowperf.png`。
- **`.popover-backdrop` 左上角 (10,10) 必须可点**（`tests/e2e/session.spec.ts:299`）：桌面左上不放高于它的元素。验收：e2e 全量。

---

### Task 1: 令牌、壁纸与窗口外观

**Files:**
- Modify: `apps/shell/src/shell/fluent.css`（令牌 L10-88、壁纸 L80-89、窗口 L91-272、贴边预览 L274-311、覆盖段窗口部分 L1319-1448）
- Modify: `apps/shell/src/shell/wallpapers.ts`
- Modify: `apps/shell/src/shell/Desktop.tsx:93-100`
- Create: `apps/shell/src/shell/wallpapers.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces: `WALLPAPERS[0] = { id: 'obsidian', name: '曜石', url: '' }`，`wallpaperAt` 不变；壁纸按钮类名 `wallpaper--obsidian` 或 `wallpaper--photo`；任务 2-5 依赖上表的令牌变量名。

- [ ] **Step 1: 写失败的测试**

`apps/shell/src/shell/wallpapers.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { WALLPAPERS, wallpaperAt } from './wallpapers';

describe('wallpapers', () => {
  it('offers the obsidian field as the first wallpaper without an image', () => {
    expect(WALLPAPERS[0]).toEqual({ id: 'obsidian', name: '曜石', url: '' });
  });

  it('keeps nine image wallpapers after it', () => {
    expect(WALLPAPERS.slice(1)).toHaveLength(9);
    expect(WALLPAPERS.slice(1).every((item) => item.url.startsWith('data:') || item.url.length > 0)).toBe(true);
  });

  it('wraps the index', () => {
    expect(wallpaperAt(WALLPAPERS.length)).toBe(WALLPAPERS[0]);
    expect(wallpaperAt(-1)).toBe(WALLPAPERS[WALLPAPERS.length - 1]);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- wallpapers.test.ts`
Expected: FAIL，`WALLPAPERS[0]` 的 id 是 `white-dwarf`。

- [ ] **Step 3: 实现壁纸**

`wallpapers.ts`：`WALLPAPERS` 数组首位插入 `{ id: 'obsidian', name: '曜石', url: '' }`，原有 9 张图片保留在后面。`Desktop.tsx` 的壁纸按钮：`className={`wallpaper ${wallpaper.id === 'obsidian' ? 'wallpaper--obsidian' : 'wallpaper--photo'}`}`，并只在 `wallpaper.url` 非空时设置 `backgroundImage`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm run test --workspace @deos/shell -- wallpapers.test.ts`
Expected: PASS。

- [ ] **Step 5: 改写令牌**

按 Global Constraints 的表改写 `fluent.css` 顶部 `.desktop` 与 `.desktop[data-theme='dark']` 的取值，加入新变量与 `--font-num`，加上低性能模式的新取值。删除 `--fluent-accent-rgb`、`--fluent-accent-hover` 的旧用途：搜索全文件，把用到它们的外壳规则一并改掉。

- [ ] **Step 6: 壁纸样式**

```css
.desktop:not(.system-workspace) .wallpaper--obsidian {
  background:
    radial-gradient(110% 85% at 10% 110%, rgba(72, 108, 168, 0.5), transparent 58%),
    radial-gradient(75% 60% at 90% -10%, rgba(120, 96, 184, 0.3), transparent 60%),
    radial-gradient(55% 45% at 72% 88%, rgba(56, 150, 136, 0.18), transparent 62%),
    linear-gradient(160deg, #0a0e15 0%, #05070a 55%, #040609 100%);
}
.desktop:not(.system-workspace) .wallpaper--photo::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(5, 7, 10, 0.35), rgba(5, 7, 10, 0.62));
}
```

曜石壁纸上再叠一层颗粒（`::after` 加 SVG `feTurbulence` 噪声，`mix-blend-mode: overlay`，`opacity: 0.55`），防止渐变色带。亮色主题下壁纸不变。

- [ ] **Step 7: 窗口外观**

在覆盖段重写窗口规则，删除前面被覆盖的旧规则（避免两套并存）：

- `.window`：`border: 1px solid var(--fluent-border)`；`border-radius: var(--fluent-radius-lg)`；`background: var(--fluent-bg-primary)`；无 `backdrop-filter`。
- 阴影：活动窗口 `inset 0 1px 0 rgba(255,255,255,.06), 0 30px 80px -20px rgba(0,0,0,.82), 0 10px 28px rgba(0,0,0,.5)`；非活动 `inset 0 1px 0 rgba(255,255,255,.04), 0 18px 44px -18px rgba(0,0,0,.7)`。去掉非活动窗口的 `filter: saturate(0.78)`，改为标题栏文字降到 `--fluent-text-secondary`。
- 活动窗口虹彩描边（`.window--active::before`，`padding: 1px`，`mask-composite: exclude`，`pointer-events: none`，`z-index: 5`）：
  `linear-gradient(130deg, rgba(169,205,255,.78), rgba(205,189,255,.34) 38%, rgba(127,227,196,.26) 68%, rgba(255,255,255,.08))`。
- `.window-titlebar`：高 44px，`padding: 0 8px 0 12px`，`gap: 10px`，去掉 `border-bottom`，背景透明。
- `.window-title`：13px/600；`> svg` 变成 26px 方块（`padding: 5px`、`border-radius: 8px`、`background: var(--fluent-bg-tertiary)`、`color: var(--fluent-text-secondary)`）。
- `.window-content`：`background: var(--fluent-bg-primary)`，`border-top: 1px solid var(--fluent-border)`。
- `.window-controls`：`align-self: center`、`gap: 2px`、`padding: 3px`、`border-radius: 11px`、`background: var(--fluent-bg-tertiary)`、`margin-right: 4px`。
- `.window .traffic-light`：32×28，`border-radius: 8px`，`color: var(--fluent-text-secondary)`，hover 背景 `var(--fluent-bg-tertiary)` 提亮到 `rgba(255,255,255,.09)`（亮色用 `rgba(15,23,42,.08)`）；关闭按钮 hover 背景 `#d94a55`、文字白色；图标 14px。
- `.snap-preview`：`border-radius: var(--fluent-radius-lg)`；`border: 1px solid rgba(169,205,255,.35)`；`background: rgba(169,205,255,.1)`；`backdrop-filter: blur(20px)`；`box-shadow: 0 16px 42px rgba(0,0,0,.3)`。
- 保留 `.window-titlebar:focus-visible` 的焦点框、`.window--dragging` / `.window--resizing` 的 `transition: none`、窗口入场动画、`.resize-handle` 定位规则。

- [ ] **Step 8: 运行检查并看图**

Run: `npm run typecheck && npm run test --workspace @deos/shell -- src/shell`（外壳单测）
Expected: typecheck 通过；外壳单测通过；`src/App.test.tsx` 的既有失败不增加。

Run: `npx playwright test tests/e2e/zz-visual.spec.ts --config=playwright.config.ts`
Expected: 1 passed。查看 `.claude/tmp/shots/01-desktop.png` 与 `03-windows.png`：壁纸是曜石渐变，窗口有发丝边，活动窗口有虹彩描边，标题栏控件是胶囊。

- [ ] **Step 9: 提交**

```bash
git add apps/shell/src/shell/fluent.css apps/shell/src/shell/wallpapers.ts apps/shell/src/shell/wallpapers.test.ts apps/shell/src/shell/Desktop.tsx
git commit -m "feat: restyle shell tokens, wallpaper and window chrome"
```

---

### Task 2: 任务栏

**Files:**
- Modify: `apps/shell/src/shell/FluentTaskbar.tsx`
- Modify: `apps/shell/src/shell/fluent.css`（任务栏 L312-566、覆盖段任务栏 L1230-1317）

**Interfaces:**
- Consumes: Task 1 的令牌变量。
- Produces: 新增类名 `taskbar-sep`、`taskbar-start-tile`。不改动任何现有类名、按钮顺序和 `aria-label`。

- [ ] **Step 1: 加包裹元素**

`FluentTaskbar.tsx`：
- 启动台按钮里的图标包一层 `<span className="taskbar-start-tile" aria-hidden="true">`。
- `.taskbar-left` 末尾（返回控制台按钮之后）加 `<span className="taskbar-sep" aria-hidden="true" />`。
- `.taskbar-center` 与 `.taskbar-right` 之间加 `<span className="taskbar-sep" aria-hidden="true" />`。

- [ ] **Step 2: 重写任务栏样式**

在覆盖段重写并删除旧任务栏规则：

- `.dock.taskbar`：`bottom: 18px`；`height: 64px`；`padding: 0 10px`；`gap: 6px`；`border-radius: var(--fluent-radius-xl)`；`background: var(--fluent-bg-panel)`；`border: 1px solid var(--fluent-border)`；`backdrop-filter: blur(var(--fluent-blur-lg)) saturate(170%)`；阴影 `inset 0 1px 0 rgba(255,255,255,.06), 0 22px 50px -14px rgba(0,0,0,.8)`。
- `.taskbar-left, .taskbar-center, .taskbar-right`：`gap: 4px`。
- `.taskbar-sep`：`width: 1px`；`height: 28px`；`margin: 0 4px`；`background: var(--fluent-border)`；`flex: none`。
- `.taskbar-btn`：48×48，`border-radius: 14px`，`color: var(--fluent-text-secondary)`；hover 背景 `var(--fluent-bg-tertiary)`（暗色再提亮到 `rgba(255,255,255,.07)`）、`transform: translateY(-2px)`、文字 `--fluent-text-primary`；`cursor: default`。
- `.taskbar-start-tile`：38×38，`border-radius: 12px`，`display: grid; place-items: center`，`color: var(--fluent-accent-ink)`，`background: linear-gradient(140deg, #a9cdff, #cdbdff)`；内部 svg 22px。`.taskbar-start.active .icon-stroke/.icon-fill` 的切换规则保留。
- `.taskbar-app-icon`：38×38，`border-radius: 12px`，`position: relative`，`overflow: hidden`，`color: var(--fluent-text-primary)`，去掉实色背景和阴影。色调用伪元素：`::before { content: ''; position: absolute; inset: 0; background: var(--fluent-app-accent); opacity: .26; }`，svg 22px 且 `position: relative`。
- 运行指示：删掉 `.taskbar-app::before` 的光晕。`.taskbar-app::after` 改为底部居中的 4×4 圆点（`bottom: 1px`，`background: rgba(255,255,255,.45)`），`.taskbar-app.running::after` 显示；`.taskbar-app.taskbar-app-active::after` 变 16×4（`margin-left: -8px`）并用 `var(--fluent-accent)`。带过渡。
- `.taskbar-avatar`：34×34，`background: linear-gradient(140deg, #a9cdff, #cdbdff)`，`color: var(--fluent-accent-ink)`，14px/700。
- `.notification-count`：玫瑰底 `var(--og-rose)`，文字 `#2a0710`，17px 高，`border: 2px solid #11151d`。
- `.taskbar-clock`：右对齐两行，时间 `font: 500 15px/1.2 var(--font-num)`，日期 11px `--fluent-text-secondary`。
- `.taskbar-tip`：`background: rgba(12,15,21,.94)`（亮色 `rgba(255,255,255,.96)`），`border: 1px solid var(--fluent-border-strong)`，12px。
- 保留 ≤640px 与 ≤360px 的紧凑规则，只把它们引用的变量换成新令牌。

- [ ] **Step 3: 运行检查并看图**

Run: `npm run typecheck && npm run test --workspace @deos/shell -- src/shell App.test.tsx`
Expected: typecheck 通过；`App.test.tsx` 仍是 3 个既有失败，其余通过。

Run: `npx playwright test tests/e2e/zz-visual.spec.ts --config=playwright.config.ts`
Expected: 1 passed。查看 `01-desktop.png`：任务栏是悬浮玻璃条，图标是色调渐变方块，聚焦应用下方是长条指示。

- [ ] **Step 4: 提交**

```bash
git add apps/shell/src/shell/FluentTaskbar.tsx apps/shell/src/shell/fluent.css
git commit -m "feat: restyle the shell dock"
```

---

### Task 3: 启动台、通知中心、账户菜单、命令面板

**Files:**
- Modify: `apps/shell/src/shell/fluent.css`（启动台 L568-726、通知 L728-832、账户 L1138-1208、覆盖段 L1680-1770）
- Modify: `apps/shell/src/shell/notification-center.css`
- Modify: `tests/e2e/zz-visual.spec.ts`（临时脚本，扩展亮色与低性能截图）

**Interfaces:**
- Consumes: Task 1 的令牌变量。
- Produces: 无新接口。组件标记不动，只改样式。

- [ ] **Step 1: 启动台样式**

- `.launchpad`：`place-items: start center`；`padding-top: 9vh`；`background: rgba(4, 6, 9, 0.5)`；`backdrop-filter: blur(8px)`。
- `.launchpad-inner`：`width: min(900px, 92vw)`；`max-height: min(76vh, 720px)`；`padding: 22px 26px 28px`；`border-radius: 24px`；`background: var(--fluent-bg-panel)`；`border: 1px solid var(--fluent-border)`。
- `.launchpad-search`：高 44px，`padding: 0 14px`，`border: 1px solid var(--fluent-border)`，`border-radius: 14px`，`background: var(--fluent-bg-tertiary)`；focus-within 边框 `var(--fluent-accent)`。
- `.launchpad-grid`：`grid-template-columns: repeat(6, minmax(0, 1fr))`；`gap: 6px`；`margin-top: 20px`。
- `.launchpad-app`：`padding: 14px 6px 12px`；`border-radius: 16px`；hover 背景 `var(--fluent-bg-tertiary)`。
- `.launchpad-icon`：60×60，`border-radius: 18px`，与任务 2 的 `.taskbar-app-icon` 同样的色调伪元素做法，svg 28px。
- `.launchpad-name`：12.5px。`.launchpad-empty`：居中，`--fluent-text-secondary`。
- ≤640px：`.launchpad-grid` 改 4 列。

- [ ] **Step 2: 通知中心样式**

- `.fluent-notification-panel`（以及覆盖段的 `> .notification-panel`）：`top: auto`；`right: 16px`；`bottom: 98px`；`width: 372px`；`height: auto`；`max-height: min(640px, calc(100vh - 120px))`；`border-radius: 20px`；`border: 1px solid var(--fluent-border)`；`background: var(--fluent-bg-panel)`；`backdrop-filter: blur(var(--fluent-blur-lg)) saturate(170%)`；`box-shadow` 用任务栏同款；入场动画保留。
- `.notification-header`：`padding: 16px 20px 12px`；标题 15px/600；去掉 `border-bottom`。
- `.fluent-notification-list`：`padding: 0 12px 12px`；`gap: 6px`。
- `.fluent-notification-item`：`padding: 11px 12px`；`border-radius: 14px`；`border: 1px solid rgba(255,255,255,.045)`；`background: rgba(255,255,255,.035)`；`.is-unread` 用 `background: rgba(169,205,255,.07)`、`border-color: rgba(169,205,255,.15)`。亮色主题下三项分别换成 `rgba(15,23,42,.03)`、`rgba(15,23,42,.06)`、`rgba(36,74,117,.07)`、`rgba(36,74,117,.18)`。
- 读 `notification-center.css` 与 `NotificationCenter.tsx`，把 `.notification-status`、`.notification-retry`、`.notification-run-action`、`.notification-run-detail` 等改用新令牌（文字 `--fluent-text-*`、强调 `--fluent-accent`、边框 `--fluent-border`）。
- ≤640px：`left: 8px; right: 8px; width: auto`。

- [ ] **Step 3: 账户菜单与命令面板样式**

- `.fluent-account-panel`：`border-radius: 18px`；`background: var(--fluent-bg-panel)`；`border: 1px solid var(--fluent-border)`；`padding: 12px`；`gap: 6px`；宽度沿用组件测得的 160-340px。
- `.fluent-account-avatar`：`background: linear-gradient(140deg, #a9cdff, #cdbdff)`；`color: var(--fluent-accent-ink)`。
- `.fluent-account-role`：底 `--fluent-accent-soft`。
- 读 `AccountMenu.tsx`，把 `.account-appearance`、`.appearance-segment`、`.appearance-row`、`.account-audit`、`.account-signout` 的颜色换成新令牌；`.account-signout` 用 `var(--og-rose)`。
- `.command-palette`：`background: var(--fluent-bg-panel)`；`border: 1px solid var(--fluent-border)`；`border-radius: var(--fluent-radius-lg)`；选中项背景 `--fluent-accent-soft`。

- [ ] **Step 4: 扩展临时视觉脚本**

在 `tests/e2e/zz-visual.spec.ts` 增加两个用例（读 `desktopStore.ts` 确认偏好键名与结构）：
- 亮色：写入 `theme: 'light'` 的偏好后打开桌面，拍 `.claude/tmp/shots/07-light.png`（桌面 + 一个窗口）。
- 低性能：写入 `lowPerf: true` 的偏好后打开桌面，打开通知中心，拍 `08-lowperf.png`。

- [ ] **Step 5: 运行检查并看图**

Run: `npm run typecheck && npm run test --workspace @deos/shell -- src/shell`
Expected: typecheck 通过；外壳单测通过（含 `NotificationCenter.test.tsx`）。

Run: `npx playwright test tests/e2e/zz-visual.spec.ts --config=playwright.config.ts`
Expected: 3 passed。查看 `02-launchpad.png`、`04-notifications.png`、`05-account.png`、`07-light.png`、`08-lowperf.png`：启动台是 6 列玻璃面板，通知中心贴右下且高度随内容，账户菜单是玻璃浮层，亮色可读，低性能模式下面板不透明。

- [ ] **Step 6: 提交**

```bash
git add apps/shell/src/shell/fluent.css apps/shell/src/shell/notification-center.css
git commit -m "feat: restyle launchpad and shell panels"
```

---

### Task 4: 桌面布局（时钟、问候、右侧快捷方式栏）

**Files:**
- Modify: `apps/shell/src/shell/DesktopSurface.tsx`
- Modify: `apps/shell/src/shell/DesktopSurface.test.tsx`
- Modify: `apps/shell/src/shell/fluent.css`（桌面 L834-1136、覆盖段桌面 L1450-1678、移动端 L1772-1807）

**Interfaces:**
- Consumes: Task 1 的令牌变量。
- Produces: 新类名 `desktop-now`、`desktop-clock`。`DesktopSurface` 仍然渲染 `nav.desktop-shortcuts[aria-label="桌面快捷方式"] > div.desktop-shortcuts-grid > button.desktop-shortcut[aria-label="打开{名称}"]`，行内 `left`/`top` 仍是像素值。

- [ ] **Step 1: 改测试**

`DesktopSurface.test.tsx`：
- 「renders five shortcuts on column-major 72px spots」里的期望 `left` 改成镜像值。网格宽 288px（4 列）时，列 0 在最右：`left` 依次为 `216px`、`216px`、`216px`、`216px`、`144px`，`top` 不变。
- 「keeps the greeting, date and new-user hint available over the wallpaper」改为「keeps the date, clock and greeting on the desktop」：断言日期文本 `${monthDay} ${weekday}`、`screen.getByText(/Demo Owner/)`，以及时钟文本匹配 `/^\d{2}:\d{2}$/`。删除「从这里开始」和「从启动台打开应用，或在任务栏切换正在运行的窗口。」的断言。
- 其余用例（选中、双击、键盘、拖动）不改。拖动用例里的坐标要落在镜像后的方块上（网格 288px、4 列，逻辑列 0 显示在 `left 216px`）：`drag(应用市场, {x:226,y:10} → {x:82,y:82})` 期望 `{ col: 1, row: 1 }` 改为 `{ col: 2, row: 1 }`。「drops onto the nearest free cell when the target is occupied」要保持真的落在已占用格子上：默认布局里逻辑格 `(0,0)` 已被应用市场占用，把终端从 `{x:226,y:226}` 拖到 `{x:200,y:10}`，镜像后落点是 `(0,0)`，期望最近的空格 `{ col: 1, row: 1 }`。e2e 的 `desktop-shortcuts.spec.ts` 把拖动方向改为向左 `startX - 72`，原有 `left 72px` / `top 216px` / 存储 `{col:1,row:3}` 的期望不变。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- DesktopSurface.test.tsx`
Expected: FAIL，期望的 `left` 与实际不符，时钟找不到。

- [ ] **Step 3: 实现**

`DesktopSurface.tsx`：
- 把日期、问候包进 `<div className="desktop-now">`，在日期和问候之间加 `<time className="desktop-clock">{HH:mm}</time>`（24 小时制，每 30 秒更新，与任务栏时钟同源）。问候保持 `{salutation}，{displayName}`。删除 `.desktop-summary` 整块。
- 快捷方式定位镜像：`left = (grid.columns - 1 - spot.col) * SHORTCUT_CELL_W`，`top` 不变；拖动结束时 `spotFromPoint` 的输入改成 `grid.columns * SHORTCUT_CELL_W - (left + SHORTCUT_CELL_W / 2)`。
- `FirstRunPicks` 放在 `.desktop-now` 内、名册位置之后（任务 5 插入名册）。

`fluent.css` 覆盖段：
- `.desktop-surface`：`position: absolute; inset: 0; padding: 56px 44px 110px; display: flex; justify-content: space-between; align-items: flex-start; pointer-events: none`。
- `.desktop-now`：`width: 372px`；`display: grid`；`gap: 0`；`pointer-events: none`；子元素 `pointer-events: auto`。
- `.desktop-date`：13px，`--fluent-text-secondary`。
- `.desktop-clock`：`font: 300 78px/1 var(--font-num)`；`letter-spacing: -0.01em`；`margin: 4px 0 8px`。
- `.desktop-greeting`：17px/600，左对齐，无文字阴影。
- `.desktop-shortcuts`：`position: absolute; top: 56px; right: 12px; bottom: 110px; width: 216px;`；`.desktop-shortcuts-grid` 保持 `position: absolute; inset: 0`。
- `.desktop-shortcut`：72×72，`border-radius: 14px`，hover 背景 `rgba(255,255,255,.05)`，选中 `rgba(255,255,255,.1)` + 边框 `--fluent-border-strong`；`.desktop-shortcut-icon` 46×46 圆角 14，用任务 2 的色调伪元素做法；`.desktop-shortcut-label` 11.5px `--fluent-text-secondary`，去掉文字阴影。
- `.first-run-picks`：`width: 100%`；`margin-top: 16px`；玻璃底（`var(--fluent-bg-secondary)` + `backdrop-filter: blur(var(--fluent-blur-md))`）；`border: 1px solid var(--fluent-border)`；`border-radius: 18px`。
- ≤640px：`.desktop-surface` 改 `padding: 20px 12px 96px; display: block`；`.desktop-now` 宽 100%，时钟 56px；`.desktop-shortcuts` 改 `position: relative; top: auto; right: auto; bottom: auto; width: 100%; height: 216px; margin-top: 16px`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm run test --workspace @deos/shell -- DesktopSurface.test.tsx`
Expected: PASS。

- [ ] **Step 5: 运行检查并看图**

Run: `npm run typecheck && npm run test --workspace @deos/shell -- src/shell`
Expected: typecheck 通过；外壳单测通过。

Run: `npx playwright test tests/e2e/zz-visual.spec.ts --config=playwright.config.ts`
Expected: 3 passed。查看 `01-desktop.png` 与 `06-mobile.png`：左侧是日期、大时钟、问候，右侧是贴右边的快捷方式栏，窄屏不溢出。

- [ ] **Step 6: 提交**

```bash
git add apps/shell/src/shell/DesktopSurface.tsx apps/shell/src/shell/DesktopSurface.test.tsx apps/shell/src/shell/fluent.css
git commit -m "feat: rebuild the desktop surface around a clock and a right-hand shortcut rail"
```

---

### Task 5: 在岗名册

**Files:**
- Create: `apps/shell/src/shell/DesktopRoster.tsx`
- Create: `apps/shell/src/shell/DesktopRoster.test.tsx`
- Modify: `apps/shell/src/shell/DesktopSurface.tsx`
- Modify: `apps/shell/src/shell/fluent.css`
- Create: `tests/e2e/desktop-roster.spec.ts`

**Interfaces:**
- Consumes: `api.employees(token, orgId)` → `{ items: ApiEmployee[] }`；`api.desktopTasks(token, orgId, '', 30)` → `{ items: ApiDesktopTask[] }`；`useSessionStore` 的 `token` 与 `user.orgId`；`launchApp`。
- Produces:
  - `export type RosterRow = { id: string; name: string; roleTitle: string; state: 'wait' | 'busy' | 'failed' | 'idle'; detail: string }`
  - `export function deriveRoster(employees: readonly ApiEmployee[], tasks: readonly ApiDesktopTask[], now: Date): RosterRow[]`
  - `export function DesktopRoster(): JSX.Element | null`
  - 根节点 `<section className="desktop-roster" aria-label="在岗数字员工">`。

**Rules:**
- 只列 `enabled` 的员工。每位员工取 `employeeId` 匹配、`createdAt` 最新的那条任务：
  - `running` / `queued` → `busy`，`detail = 正在执行：${title}`
  - `awaiting_confirmation` → `wait`，`detail = 等你确认：${title}`
  - `failed` → `failed`，`detail = 上次运行失败`
  - 其它或没有任务 → `idle`，`nextRunAt` 在 24 小时内则 `detail = 待命 · 下次 ${HH:mm}`，否则 `待命`
- 排序：`wait`、`busy`、`failed`、`idle`，组内保持接口顺序；最多 6 行。
- 加载中、请求失败、接口返回空列表时整个名册不渲染。
- 每 30 秒刷新一次；卸载或账号变化时中止请求，丢弃过期结果。
- 行是一个按钮，点击调用 `launchApp('system-xunxing')`。

- [ ] **Step 1: 写失败的测试**

`DesktopRoster.test.tsx` 用 `vi.mock('../api/client')` 和 `vi.mock('./launcher')`，覆盖：
- `deriveRoster`：四种状态各自的 `state` 与 `detail`；禁用员工被过滤；同一员工多条任务取最新；超过 6 行被截断；`nextRunAt` 超过 24 小时显示 `待命`。
- 组件：渲染 `区域 在岗数字员工`，行数与 `deriveRoster` 一致，表头摘要是 `${busy} 位在忙 · ${idle} 位待命`（有等待确认的行时追加 ` · ${wait} 位等你确认`）；点击行调用 `launchApp('system-xunxing')`。
- 组件：接口抛错或返回空列表时 `queryByRole('region', { name: '在岗数字员工' })` 为 null。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- DesktopRoster.test.tsx`
Expected: FAIL，`DesktopRoster` 模块不存在。

- [ ] **Step 3: 实现 `DesktopRoster.tsx`**

按 Rules 实现。图标用 lucide-react 的 `Bot`（18px），行首方块颜色随状态：wait `--og-amber`、busy `--fluent-accent`、failed `--og-rose`、idle `--fluent-text-tertiary`。`wait` 行右侧显示一个 `span.roster-row-action`（文字「确认」，只是视觉，整行才是按钮）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm run test --workspace @deos/shell -- DesktopRoster.test.tsx`
Expected: PASS。

- [ ] **Step 5: 接入桌面并写样式**

`DesktopSurface.tsx`：在 `.desktop-now` 里、问候之后、`FirstRunPicks` 之前渲染 `<DesktopRoster />`。

`fluent.css`：
- `.desktop-roster`：`margin-top: 30px`；`padding: 14px 10px 8px`；`border-radius: 18px`；`background: var(--fluent-bg-secondary)`；`border: 1px solid var(--fluent-border)`；`backdrop-filter: blur(var(--fluent-blur-md)) saturate(170%)`；`pointer-events: auto`。
- `.roster-head`：两端对齐，标题 13px/600，摘要 12px `--fluent-text-secondary`。
- `.roster-row`：`display: grid; grid-template-columns: 36px minmax(0, 1fr) auto; gap: 12px; align-items: center; width: 100%; padding: 9px 8px; border-radius: 12px; text-align: left`；hover 背景 `var(--fluent-bg-tertiary)`。
- `.roster-row-tile`：36×36 圆角 11，色调伪元素。
- `.roster-row-name`：13px/600，带 7px 状态点（颜色同方块）；`.roster-row-detail`：12px `--fluent-text-secondary`，单行省略。
- `.roster-row-action`：`height: 26px; padding: 0 11px; border-radius: 8px; font-size: 12px; color: var(--og-amber); background: color-mix(in srgb, var(--og-amber) 13%, transparent); border: 1px solid color-mix(in srgb, var(--og-amber) 28%, transparent)`。

- [ ] **Step 6: 写 e2e**

`tests/e2e/desktop-roster.spec.ts`：`mockControlPlane` + `seedSession`，打开 `/console/os`，断言 `getByRole('region', { name: '在岗数字员工' })` 可见且包含 mock 里的员工名「标讯监控员」；点击该行后 `getByRole('dialog', { name: '七曜巡星' })` 可见。参考 `tests/e2e/desktop-shortcuts.spec.ts` 的写法。

- [ ] **Step 7: 运行检查并看图**

Run: `npm run typecheck && npm run test --workspace @deos/shell -- src/shell`
Expected: typecheck 通过；外壳单测通过。

Run: `npx playwright test tests/e2e/desktop-roster.spec.ts tests/e2e/zz-visual.spec.ts --config=playwright.config.ts`
Expected: 全部 passed。查看 `01-desktop.png`：问候下方是玻璃名册。

- [ ] **Step 8: 提交**

```bash
git add apps/shell/src/shell/DesktopRoster.tsx apps/shell/src/shell/DesktopRoster.test.tsx apps/shell/src/shell/DesktopSurface.tsx apps/shell/src/shell/fluent.css tests/e2e/desktop-roster.spec.ts
git commit -m "feat: show on-duty digital employees on the desktop"
```

---

### Task 6: 文档、全量检查与收尾

**Files:**
- Modify: `docs/development.md`
- Delete: `tests/e2e/zz-visual.spec.ts`

**Interfaces:**
- Consumes: 任务 1-5 的提交。
- Produces: 无。

- [ ] **Step 1: 更新文档**

在 `docs/development.md` 的「历史交接与验收」下新增一节「2026-12-05 曜石玻璃外壳」，写明：基线 `fbbce7a`、最终提交、分支 `feat/obsidian-glass-shell`、改动范围（外壳样式、桌面布局、在岗名册）、实际通过的检查与待验项、验证环境（Windows 11、Node 24、Chromium 1440×900）、未合入未发布。设计说明链接到 `superpowers/specs/2026-12-05-obsidian-glass-shell-design.md`。记录两个已知取舍：窗口不做背景模糊；名册不显示进度条。

- [ ] **Step 2: 删除临时脚本并确认工作区**

```bash
git rm --cached tests/e2e/zz-visual.spec.ts 2>/dev/null; rm tests/e2e/zz-visual.spec.ts
git status --short
```
Expected: 只剩 `docs/development.md` 的改动。

- [ ] **Step 3: 全量检查**

Run: `npm run lint && npm run typecheck && npm run build && npm run format:check && npm run test:contracts`
Expected: 全部通过。

Run: `npm run test:web`
Expected: 只有 `src/App.test.tsx` 的 3 个既有失败，其余通过。（`npm run check` 会在这一步停下，属预期。）

Run: `npm run test:e2e`
Expected: 全部通过。

Run: `npm run check:docs`
Expected: 通过。

- [ ] **Step 4: 提交**

```bash
git add docs/development.md
git commit -m "docs: record the obsidian glass shell rollout"
```
