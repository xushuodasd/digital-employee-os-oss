# 数字员工工作台实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 WebOS 中新增「数字员工」应用，把已有的员工 CRUD、立即运行、运行记录与定时调度能力变成可用产品。

**Architecture:** 纯前端四层：纯函数领域模型（`employeeModel.ts`）→ 两个数据 Hook（员工列表/变更/轮询、运行记录轮询）→ 三个展示组件（列表、编辑、运行记录）→ 应用装配与桌面注册。所有网络请求走现有 `api/client.ts`，不新增接口、不改后端、不改 OpenAPI。

**Tech Stack:** React 19、TypeScript、Zustand、Vitest + Testing Library、Playwright、Fluent CSS 变量。

**Spec:** `docs/superpowers/plans/2026-12-07-overnight-enterprise-completion.md`

## Global Constraints

- 只改 `apps/shell` 与本计划列出的文档、e2e；`apps/control-plane/**`、`apps/shell/src/api/client.ts`、`apps/shell/src/shell/XunxingAgent.tsx` 不改。
- 员工数据按组织隔离；所有请求以 `sessionKey = orgId:userId:token` 为栅栏，账号切换或退出后旧响应不得写入。
- 写操作仅对 `employee.manage` 权限开放；权限信息缺失时允许 `owner`/`admin` 角色兜底，其他角色只读。
- 所有面向用户的文案使用中文；错误不得泄露 token、traceId 或后端内部细节。
- 字段上限与后端一致：名称 1–40 字、岗位 ≤40、描述 ≤500、系统提示词 ≤4000、任务指令 1–4000、运行输入 ≤4000、工具 ≤8。
- 只允许低危只读工具：`bids.search`、`approvals.list`。前端维护同名常量，后端仍是最终校验方。
- 不新增依赖；沿用 `--fluent-*`、`--brand`、`--text-*` 变量与现有应用样式习惯。
- 轮询间隔 10 秒；窗口不活跃（`active === false`）或标签页隐藏时暂停，恢复时立即刷新一次。
- 每次成功变更（创建/更新/启停/删除/运行）后重新拉取列表与汇总；不做乐观数据替换。
- 运行记录只取最近 30 条（`employeeRuns` 的 `limit=30`），不做客户端分页。

## Review Focus

- **空组织**：没有任何员工（也无种子数据）时，必须显示引导并允许创建第一个员工，而不是空白页。测试：Task 5 空状态。
- **权限与过期会话**：只读成员不得看到写操作；403 与账号切换必须清空旧组织数据。测试：Task 2 账号栅栏、Task 7 只读视图。
- **运行竞态**：重复点击「立即运行」不得产生两次请求；运行从 queued→succeeded 的轮询与手动刷新不得互相覆盖。测试：Task 2 运行中状态、Task 3 轮询栅栏。
- **长文本与窄窗口**：4000 字提示词/输出、长工具名在 420px 最小窗口中不撑破布局。测试：Task 4 上限、Task 6 长输出渲染；CSS 使用 `overflow-wrap: anywhere` 与可滚动 `pre`。
- **班次边界**：空班次表示仅手动运行；非法 cron 与服务端拒绝必须在提交前或保存后明确提示。测试：Task 1 校验、Task 7 保存失败提示。

---

### Task 1: 领域模型与格式化

**Files:**
- Create: `apps/shell/src/employees/employeeModel.ts`
- Test: `apps/shell/src/employees/employeeModel.test.ts`

**Interfaces:**
- Consumes: `ApiEmployee`、`ApiEmployeeInput`、`ApiEmployeeRun`、`ApiUser`、`ApiError`。
- Produces:
  - `EMPLOYEE_TOOL_OPTIONS: readonly { name: string; label: string }[]`
  - `SCHEDULE_PRESETS: readonly { id: string; label: string; cron: string }[]`
  - `RUN_STATUS_LABELS: Record<ApiEmployeeRun['status'], string>`
  - `TRIGGER_LABELS: Record<'manual' | 'schedule', string>`
  - `formatCostMicros(micros: number): string`
  - `formatPercent(value: number): string`
  - `formatDateTime(value?: string): string`
  - `formatDuration(startedAt?: string, finishedAt?: string): string`
  - `formatSchedule(schedule: string): string`
  - `scheduleError(schedule: string): string | null`
  - `validateEmployeeDraft(input: ApiEmployeeInput): string | null`
  - `employeeToInput(employee: ApiEmployee): ApiEmployeeInput`
  - `canManageEmployees(user: Pick<ApiUser, 'roles' | 'permissions'> | null): boolean`
  - `employeeActionError(error: unknown): string`
  - `stepStatusLabel(status: string): string`

- [ ] **Step 1: Write the failing tests**

```ts
it('formats micros as CNY with 2–4 decimals', () => {
  expect(formatCostMicros(0)).toBe('¥0.00');
  expect(formatCostMicros(1_234)).toBe('¥0.0012');
});
it('renders percentages without trailing zeroes', () => {
  expect(formatPercent(100)).toBe('100%');
  expect(formatPercent(66.7)).toBe('66.7%');
});
it('accepts only empty or five-field schedules', () => {
  expect(scheduleError('')).toBeNull();
  expect(scheduleError('0 9 * * 1-5')).toBeNull();
  expect(scheduleError('0 9 * *')).toBe('班次需为 5 段 cron 表达式');
});
it('validates required fields and limits', () => {
  expect(validateEmployeeDraft(validDraft())).toBeNull();
  expect(validateEmployeeDraft({ ...validDraft(), name: '' })).toBe('请填写名称');
  expect(validateEmployeeDraft({ ...validDraft(), model: '' })).toBe('请选择模型');
  expect(validateEmployeeDraft({ ...validDraft(), instruction: '' })).toBe('请填写任务指令');
  expect(validateEmployeeDraft({ ...validDraft(), name: '字'.repeat(41) })).toBe('名称最多 40 字');
  expect(validateEmployeeDraft({ ...validDraft(), schedule: 'bad' })).toBe(
    '班次需为 5 段 cron 表达式',
  );
});
it('gates writes on employee.manage with an owner/admin fallback', () => {
  expect(canManageEmployees({ roles: ['owner'] })).toBe(true);
  expect(canManageEmployees({ roles: ['admin'] })).toBe(true);
  expect(canManageEmployees({ roles: ['viewer'] })).toBe(false);
  expect(
    canManageEmployees({ roles: ['viewer'], permissions: ['employee.manage'] }),
  ).toBe(true);
  expect(canManageEmployees(null)).toBe(false);
});
it('maps API failures to safe messages', () => {
  expect(employeeActionError(new ApiError(403, 'FORBIDDEN', 'x'))).toBe(
    '没有管理数字员工的权限。',
  );
  expect(employeeActionError(new ApiError(400, 'VALIDATION_ERROR', 'name 需为 1-40 字'))).toBe(
    'name 需为 1-40 字',
  );
  expect(employeeActionError(new Error('boom'))).toBe('操作失败，请稍后重试。');
});
```

Also assert: `formatSchedule('')` is `'仅手动'` and `formatSchedule('0 9 * * *')` is `'定时 0 9 * * *'`; `employeeToInput` copies exactly the ten input fields and drops stats/id; `formatDuration` returns `'3.2 秒'` and `'2 分 5 秒'`, `'—'` when times are missing; `TRIGGER_LABELS` manual 手动 / schedule 定时; `stepStatusLabel('executed')` 已执行, unknown returns raw.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/employeeModel.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `employeeModel.ts`**

`formatCostMicros` uses `Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 4 })` on `micros / 1_000_000`. `formatDuration` uses seconds with one decimal below 60, otherwise `m 分 s 秒`. `validateEmployeeDraft` returns the first matching rule in this order: 名称、模型、任务指令、描述、系统提示词、班次. `employeeActionError`: `ApiError` 403 → 权限文案；400 → 服务端 `message`；404 → `数字员工不存在或已被删除。`；其他 → 通用文案。

Tool options:

```ts
// Mirrors the low-risk tools in apps/control-plane/internal/httpapi/copilot_tools.go.
export const EMPLOYEE_TOOL_OPTIONS = [
  { name: 'bids.search', label: '检索标讯' },
  { name: 'approvals.list', label: '查看审批' },
] as const;
```

Schedule presets: 仅手动 `''`、每天 9:00 `0 9 * * *`、工作日 9:00 `0 9 * * 1-5`、每小时 `0 * * * *`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/employeeModel.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/employeeModel.ts apps/shell/src/employees/employeeModel.test.ts
git commit -m "feat: add employee workbench domain helpers"
```

---

### Task 2: 员工列表、汇总与变更 Hook

**Files:**
- Create: `apps/shell/src/employees/useEmployeeWorkbench.ts`
- Test: `apps/shell/src/employees/useEmployeeWorkbench.test.tsx`

**Interfaces:**
- Consumes: `api.employees`, `api.employeeSummary`, `api.modelAdapters`, `api.createEmployee`, `api.updateEmployee`, `api.deleteEmployee`, `api.runEmployee`; `employeeToInput`, `employeeActionError`; `isCurrentAccountSession`, `useSessionStore` only for tests.
- Produces:

```ts
export const EMPLOYEE_REFRESH_MS = 10_000;

export type EmployeeWorkbenchOptions = {
  token: string | null;
  orgId: string | null;
  userId: string | null;
  active: boolean;
};

export type EmployeeWorkbench = {
  employees: ApiEmployee[];
  summary: ApiEmployeeSummary | null;
  modelOptions: { id: string; label: string }[];
  state: 'idle' | 'loading' | 'ready' | 'error';
  loadError: 'unauthorized' | 'failed' | null;
  busy: boolean;
  actionError: string | null;
  runningEmployeeId: string | null;
  reload: () => void;
  clearActionError: () => void;
  create: (input: ApiEmployeeInput) => Promise<ApiEmployee | null>;
  update: (id: string, input: ApiEmployeeInput) => Promise<ApiEmployee | null>;
  remove: (id: string) => Promise<boolean>;
  toggle: (employee: ApiEmployee, enabled: boolean) => Promise<boolean>;
  run: (employeeId: string, input: string) => Promise<ApiEmployeeRun | null>;
};
```

- [ ] **Step 1: Write the failing tests**

Mock the API module the way `DesktopRoster.test.tsx` does. Cover:

1. `loads employees, the summary and model options` — `api.employees` and `api.employeeSummary` resolve; state becomes `ready`; `modelOptions` is `[{ id: 'deos-fast', label: 'deos-fast' }]`.
2. `keeps the list when only the summary fails` — summary rejects; `state === 'ready'`, `summary === null`.
3. `reports unauthorized when the list is forbidden` — `ApiError(403)` → `state === 'error'`, `loadError === 'unauthorized'`.
4. `stays idle until active` — `active: false` renders no calls; rerender `active: true` loads.
5. `creates, refreshes and returns the employee` — `create` posts the exact input; list call count increases; `busy` returns to false.
6. `surfaces a server validation message` — `createEmployee` rejects `ApiError(400, 'VALIDATION_ERROR', 'name 需为 1-40 字')`; `actionError` equals that text; the list is unchanged.
7. `toggles with the full employee body` — `toggle(employee, false)` calls `updateEmployee` with `{ ...employeeToInput(employee), enabled: false }`.
8. `deletes and refreshes` — `remove` resolves; `deleteEmployee` called with the id; list refetched.
9. `marks the employee as running while the request is in flight` — use a deferred promise; `runningEmployeeId === 'employee-1'`; resolve; it clears and returns the run.
10. `refreshes every 10 seconds while active` — fake timers; after `EMPLOYEE_REFRESH_MS` the list is fetched again.
11. `pauses polling while the document is hidden` — override `document.visibilityState` to `'hidden'`, advance timers, no extra call; dispatch `visibilitychange` after restoring `'visible'` and expect one immediate refresh.
12. `ignores a response from the previous account` — deferred first load, rerender with a new token/org, resolve old; employees stay from the new account.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/useEmployeeWorkbench.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the hook**

Rules:
- First load sets `state: 'loading'`; `api.employees` is required, `api.employeeSummary` is best-effort (`catch` → `null`); `api.modelAdapters` is best-effort and never blocks the list.
- Fence every response with a monotonically increasing request id and the captured `sessionKey`; also check `isCurrentAccountSession(token, account)`.
- Polling: `window.setInterval` at `EMPLOYEE_REFRESH_MS`, only when `active` and `document.visibilityState !== 'hidden'`; add a `visibilitychange` listener that refreshes immediately on visible.
- Mutations: set `busy`, clear `actionError`, call the API, then `refresh()`; on failure set `actionError = employeeActionError(error)` and leave the list as-is. `run` uses `runningEmployeeId` instead of `busy` for its own button state.
- `modelOptions` maps `modelAdapters.models` to `{ id, label: displayName }`; on failure keep `[]`.
- Leaving `active` or losing the account clears employees/summary and returns to `idle`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/useEmployeeWorkbench.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/useEmployeeWorkbench.ts apps/shell/src/employees/useEmployeeWorkbench.test.tsx
git commit -m "feat: load and mutate employees with polling"
```

---

### Task 3: 运行记录 Hook

**Files:**
- Create: `apps/shell/src/employees/useEmployeeRuns.ts`
- Test: `apps/shell/src/employees/useEmployeeRuns.test.tsx`

**Interfaces:**
- Consumes: `api.employeeRuns(token, orgId, employeeId, 30)`.
- Produces:

```ts
export const EMPLOYEE_RUNS_REFRESH_MS = 10_000;

export type EmployeeRunsOptions = {
  token: string | null;
  orgId: string | null;
  userId: string | null;
  employeeId: string | null;
  active: boolean;
};

export type EmployeeRunsState = {
  items: ApiEmployeeRun[];
  scope: string | null;
  state: 'idle' | 'loading' | 'ready' | 'error';
  refresh: () => void;
};
```

- [ ] **Step 1: Write the failing tests**

1. `loads the latest 30 runs for one employee` — asserts `employeeRuns` called with `('token-1', 'org-1', 'employee-1', 30)`.
2. `clears when no employee is selected` — `employeeId: null` → `state === 'idle'`, no call.
3. `reports a failed load` — rejected call → `state === 'error'`, `items === []`.
4. `polls while the employee stays selected` — fake timers advance `EMPLOYEE_RUNS_REFRESH_MS` → second call.
5. `pauses while the document is hidden` — same pattern as Task 2.
6. `ignores runs from the previous employee` — deferred response for employee A, switch to B, resolve A; items are B's.
7. `ignores runs after the account token changes` — same deferred pattern with a new token; the old response never renders.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/useEmployeeRuns.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the hook**

Use `sessionKey = orgId && userId && token ? `${orgId}:${userId}:${token}` : null` and `scope = employeeId ? `${sessionKey}:${employeeId}` : null`; expose items only when the stored scope matches the current one. Fence every response with a request id, the captured scope, and `isCurrentAccountSession(token, { id: userId, orgId })`. `refresh()` re-runs the fetch without flipping to `loading` after the first page. Poll on the same 10-second cadence with the same active/visibility rules.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/useEmployeeRuns.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/useEmployeeRuns.ts apps/shell/src/employees/useEmployeeRuns.test.tsx
git commit -m "feat: poll employee run history"
```

---

### Task 4: 员工编辑表单

**Files:**
- Create: `apps/shell/src/employees/EmployeeEditor.tsx`
- Test: `apps/shell/src/employees/EmployeeEditor.test.tsx`

**Interfaces:**
- Consumes: `EMPLOYEE_TOOL_OPTIONS`, `SCHEDULE_PRESETS`, `validateEmployeeDraft`.
- Produces:

```ts
export type EmployeeEditorProps = {
  employee: ApiEmployee | null;
  modelOptions: { id: string; label: string }[];
  saving: boolean;
  error: string | null;
  onSubmit: (input: ApiEmployeeInput) => void;
  onCancel: () => void;
};
```

- [ ] **Step 1: Write the failing tests**

1. `submits a new employee with defaults` — fill 名称/任务指令, click 工作日 9:00, click 保存; `onSubmit` receives `{ name, roleTitle: '', description: '', model: 'deos-fast', systemPrompt: '', instruction, tools: [], schedule: '0 9 * * 1-5', timezone: 'Asia/Shanghai', enabled: true }`.
2. `prefills an existing employee` — all fields reflect the employee; toggle 查看审批 adds `approvals.list`; save emits the updated body.
3. `blocks an invalid draft` — submit with empty name shows `请填写名称` and `onSubmit` is not called.
4. `shows save state and server error` — `saving` disables 保存 (`正在保存…`), `error` renders `role="alert"`.
5. `cancels without submitting` — click 取消 → `onCancel`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeEditor.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the form**

Region `aria-label="员工编辑"`. Fields with labels: 名称、岗位、描述、模型、系统提示词、任务指令、工具、班次、时区、启用. Model is an `<input list="employee-model-options">` plus `<datalist>` built from `modelOptions` (manual ID remains possible when the catalog is unavailable). Schedule is a text input plus preset buttons; 仅手动 sets `''`. `maxLength` mirrors backend limits; textareas show the 4000-char cap in helper text. Submit validates locally before calling `onSubmit`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeEditor.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/EmployeeEditor.tsx apps/shell/src/employees/EmployeeEditor.test.tsx
git commit -m "feat: add the employee editor"
```

---

### Task 5: 员工列表与行内操作

**Files:**
- Create: `apps/shell/src/employees/EmployeeList.tsx`
- Test: `apps/shell/src/employees/EmployeeList.test.tsx`

**Interfaces:**
- Consumes: formatting helpers from Task 1.
- Produces:

```ts
export type EmployeeListProps = {
  employees: ApiEmployee[];
  summary: ApiEmployeeSummary | null;
  canManage: boolean;
  busy: boolean;
  runningEmployeeId: string | null;
  actionError: string | null;
  onCreate: () => void;
  onEdit: (employee: ApiEmployee) => void;
  onOpenRuns: (employee: ApiEmployee) => void;
  onRun: (employee: ApiEmployee, input: string) => void;
  onToggle: (employee: ApiEmployee, enabled: boolean) => void;
  onDelete: (employee: ApiEmployee) => void;
};
```

- [ ] **Step 1: Write the failing tests**

1. `shows the summary and employee cards` — 今日运行 12、成功率 91.7%、成本 ¥0.42、启用 3/5; a card shows 名称、岗位、班次、下次运行、最近状态.
2. `guides an empty organization` — `employees: []` shows 还没有数字员工 and the 创建第一个数字员工 button calls `onCreate`.
3. `hides writes for read-only members` — `canManage: false` hides 新建/编辑/删除/启用/立即运行 but keeps 运行记录.
4. `submits an immediate run with optional input` — click 立即运行, empty textarea → `onRun(employee, '')`; non-empty is trimmed.
5. `requires a second click to delete` — first 删除 shows 确认删除/取消; 确认删除 calls `onDelete`; 取消 restores.
6. `disables the running employee` — when `runningEmployeeId === employee.id`, the run button reads 正在提交… and is disabled.
7. `toggles enabled state` — the switch/button calls `onToggle(employee, false)` for an enabled employee.
8. `shows an action error` — `actionError` renders `role="alert"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeList.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the list**

Region `aria-label="数字员工列表"`. Summary row uses `<dl>` cards. Each employee is an `<article>` with a status dot, schedule line (`formatSchedule`: empty → 仅手动，否则显示 cron 与下次运行), and action buttons. The immediate-run form is inline per card with `<textarea maxLength={4000} aria-label="本次输入">`, 开始运行/取消. Delete confirmation is local state (`deletingId`), no `window.confirm`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeList.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/EmployeeList.tsx apps/shell/src/employees/EmployeeList.test.tsx
git commit -m "feat: add the employee list"
```

---

### Task 6: 运行记录与详情

**Files:**
- Create: `apps/shell/src/employees/EmployeeRuns.tsx`
- Test: `apps/shell/src/employees/EmployeeRuns.test.tsx`

**Interfaces:**
- Consumes: `RUN_STATUS_LABELS`, `TRIGGER_LABELS`, `formatDateTime`, `formatDuration`, `formatCostMicros`, `stepStatusLabel`.
- Produces:

```ts
export type EmployeeRunsProps = {
  employee: ApiEmployee;
  items: ApiEmployeeRun[];
  state: 'idle' | 'loading' | 'ready' | 'error';
  canManage: boolean;
  running: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onRetry: (run: ApiEmployeeRun) => void;
};
```

- [ ] **Step 1: Write the failing tests**

1. `renders run rows with status, trigger, duration, tokens and cost`.
2. `expands one run to show input, output, error and steps` — steps show 工具名 + 状态 label + 摘要; long output lives in a `<pre>`.
3. `shows loading, empty and error states`.
4. `retries a failed run only for managers` — 重试 hidden when `canManage: false`; visible otherwise; disabled while `running`; calls `onRetry(run)`.
5. `returns to the employee list` — 返回 calls `onBack`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeRuns.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the runs view**

Region `aria-label="运行记录"`. Header: 返回, employee name, 刷新 button. Rows are `<article>` with a disclosure button (`aria-expanded`) that toggles the detail. Detail renders 输入、输出 (`<pre>`)、错误、工具步骤. Step rows label `kind === 'note'` as 说明, otherwise the tool name; unknown statuses fall back to the raw value. `onRetry` is offered for `status === 'failed'` with the run's original `input`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeRuns.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/EmployeeRuns.tsx apps/shell/src/employees/EmployeeRuns.test.tsx
git commit -m "feat: add employee run history"
```

---

### Task 7: 应用装配

**Files:**
- Create: `apps/shell/src/employees/EmployeeApp.tsx`
- Create: `apps/shell/src/employees/employees.css`
- Modify: `apps/shell/src/styles.css` (remove the orphaned legacy `.employee-*` rules named below)
- Test: `apps/shell/src/employees/EmployeeApp.test.tsx`

**Interfaces:**
- Consumes: `useEmployeeWorkbench`, `useEmployeeRuns`, `EmployeeList`, `EmployeeEditor`, `EmployeeRuns`, `canManageEmployees`.
- Produces: `export default function EmployeeApp({ active }: { active?: boolean }): ReactElement` (default export, matching every other registry entry consumed by `lazy()`).

- [ ] **Step 1: Write the failing tests**

1. `shows a permission message on 403` — `api.employees` rejects 403 → 没有查看数字员工的权限。
2. `creates an employee and returns to the list` — 新建员工 → fill → 保存 → `createEmployee` called; refreshed list shows the new card.
3. `edits an employee` — 编辑 → change 名称 → 保存 → `updateEmployee` called with the id.
4. `runs and opens the run history` — 立即运行 → 开始运行 → `runEmployee` called; 已提交运行，状态会自动刷新。; 运行记录 → run row → expand → output visible.
5. `deletes an employee` — 删除 → 确认删除 → `deleteEmployee` called; card disappears after refresh.
6. `hides write actions for viewers` — session user with `roles: ['viewer']` sees no 新建/编辑.

Use `vi.mock('../api/client', ...)` with all six employee methods plus `modelAdapters`; set `useSessionStore` per test.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeApp.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `EmployeeApp` and styles**

View state:

```ts
type EmployeeView =
  | { kind: 'list' }
  | { kind: 'create' }
  | { kind: 'edit'; employeeId: string }
  | { kind: 'runs'; employeeId: string };
```

Call both hooks unconditionally before rendering: `useEmployeeWorkbench({ token, orgId, userId, active: active !== false })` and `useEmployeeRuns({ token, orgId, userId, employeeId: view.kind === 'runs' ? view.employeeId : null, active: active !== false })`.

Wire the views:

- `EmployeeList` gets `employees`, `summary`, `canManage`, `busy`, `runningEmployeeId`, `actionError`; `onCreate`/`onEdit` switch views; `onOpenRuns` switches to runs; `onToggle`, `onDelete`, `onRun` call the matching workbench methods.
- `EmployeeEditor` gets `employee` (found by `view.employeeId`, `null` for create), `key={employee?.id ?? 'new'}`, `modelOptions`, `saving={workbench.busy}`, `error={workbench.actionError}`, `onSubmit` calling `workbench.create` or `workbench.update` and returning to the list only when it resolves non-null, `onCancel` returning to the list.
- `EmployeeRuns` gets `employee`, `items`, `state`, `canManage`, `running`, `onBack`, `onRefresh`, `onRetry` as described below.

Root `<section className="employees-app" aria-label="数字员工">`. Header: 标题 + 新建员工 (managers only). Signed-out state shows 登录已过期，请重新登录。 Loading/error/retry use the loaded workbench state. `runs` view only mounts when the selected employee still exists; otherwise return to the list. After a successful run, set a local notice for 3 seconds. `canManage = canManageEmployees(user)`.

Wire the runs view with `items={runs.items}`, `state={runs.state}`, `onRefresh={runs.refresh}`, `onBack={() => setView({ kind: 'list' })}`, `running={workbench.runningEmployeeId === employee.id}`, and `onRetry={(run) => { void workbench.run(run.employeeId, run.input); runs.refresh(); }}`. The list calls `onRun` through `workbench.run` and shows the same notice.

CSS: two-column summary `grid-template-columns: repeat(auto-fit, minmax(140px, 1fr))`; cards `repeat(auto-fill, minmax(300px, 1fr))`; below 560px single column; long text `overflow-wrap: anywhere`; `pre` max-height 240px with `overflow: auto`; focus-visible outlines using `--brand` or `--fluent-accent`.

Style collision to resolve: `apps/shell/src/styles.css:2410-2474,2820-2830` defines `.employee-banner`, `.employee-summary`, `.employee-summary > div`, `.employee-list`, and `.employee-empty`; `:2640-2817` defines `.employee-runs`, `.employee-runs-head`, `.employee-run`, `.employee-run-status`, `.employee-run-trigger`, `.employee-run-time`, `.employee-run-cost`, and `.employee-run-detail*`. A grep shows no consumer other than the new employee components. Remove those orphaned legacy rules (or override every property under `.employees-app`) so the new summary cards, list and run rows are not forced into the old grids/borders/overflow. Use `employees-*`-prefixed or `.employees-app`-scoped selectors for the new rules.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/shell && npx vitest run src/employees/EmployeeApp.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/employees/EmployeeApp.tsx apps/shell/src/employees/employees.css apps/shell/src/employees/EmployeeApp.test.tsx
git commit -m "feat: compose the employee workbench app"
```

---

### Task 8: 桌面注册、端到端回归与文档

**Files:**
- Modify: `apps/shell/src/shell/types.ts` (add `'system-employees'` to `AppId`)
- Modify: `apps/shell/src/shell/appRegistry.tsx` (add to `systemApps`, import `Bot`)
- Modify: `apps/shell/src/shell/appRegistry.test.ts`
- Create: `tests/e2e/employees.spec.ts`
- Modify: `docs/qiyao-os-workspace.md`
- Modify: `docs/development.md`

**Interfaces:**
- Consumes: `EmployeeApp` from Task 7; `mockControlPlane`, `seedSession`, `seedDesktopPreferences` from `./api-mock`.
- Produces: app id `system-employees`, available to both personal and team workspaces.

- [ ] **Step 1: Write the failing registry test**

```ts
expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-employees');
expect(systemAppsForWorkspace('team').map(({ id }) => id)).toContain('system-employees');
expect(getApp('system-employees').name).toBe('数字员工');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd apps/shell && npx vitest run src/shell/appRegistry.test.ts`
Expected: FAIL — app not registered.

- [ ] **Step 3: Write the failing e2e**

One test, `creates, runs and reviews a digital employee`:

1. `mockControlPlane` + `seedSession` + `welcomeSeen: true`.
2. Keep in-memory `employees: ApiEmployee[]` and `runs: ApiEmployeeRun[]` in the test.
3. Route `GET/POST /v1/orgs/{org}/employees`, `GET /employees/summary`, `POST /employees/{id}/run`, `GET /employees/{id}/runs`, `PUT/DELETE /employees/{id}` to that state.
4. Open the launchpad (`.dock-launchpad`), click the 数字员工 tile.
5. Empty state → 创建第一个数字员工 → fill 名称/任务指令 → 保存 → card visible.
6. 立即运行 → 开始运行 → notice visible → 运行记录 → run row → expand → output visible.
7. Assert the POST bodies contain the expected input.

- [ ] **Step 4: Run it to verify it fails**

Run: `npx playwright test --config=playwright.config.ts tests/e2e/employees.spec.ts`
Expected: FAIL — the launchpad has no 数字员工 tile because the app is not registered yet.

- [ ] **Step 5: Register the app and update docs**

Registry entry in `systemApps`:

```tsx
{
  id: 'system-employees',
  name: '数字员工',
  description: '创建数字员工、安排班次并查看运行',
  category: '系统',
  icon: Bot,
  accent: '#8fd0c2',
  component: lazy(() => import('../employees/EmployeeApp')),
  defaultSize: { w: 1040, h: 720 },
  minSize: { w: 420, h: 360 },
  singleton: true,
}
```

Docs:
- `docs/qiyao-os-workspace.md` line 19: add 数字员工 to the launchpad list (both workspaces).
- Add a 数字员工 section after the 文件 section: entry, summary cards, create/edit fields and limits, immediate run, run history, 10-second polling with visibility pause, read-only members, no new APIs.
- `docs/development.md` 任务索引: add a row linking `apps/shell/src/employees/EmployeeApp.tsx`, this plan, and the verification commands.

If the e2e exposes a real selector or payload mismatch, fix the production code or the spec only where the plan was wrong; do not weaken assertions.

- [ ] **Step 6: Verify all three pass**

Run: `cd apps/shell && npx vitest run src/shell/appRegistry.test.ts` → PASS.
Run: `npx playwright test --config=playwright.config.ts tests/e2e/employees.spec.ts` → PASS (1 test).
Run: `npm run check:docs` → `fail 0`.

- [ ] **Step 7: Commit**

```bash
git add apps/shell/src/shell/types.ts apps/shell/src/shell/appRegistry.tsx apps/shell/src/shell/appRegistry.test.ts tests/e2e/employees.spec.ts docs/qiyao-os-workspace.md docs/development.md
git commit -m "feat: register and cover the digital employee workbench"
```

---

### Task 9: 全量验证与交接

- [ ] **Step 1: Run the full check**

Run: `npm run check`
Expected: lint、typecheck、单元测试、build 全绿；`format:check` 只允许既有的未改动文件告警，新增文件必须通过。

- [ ] **Step 2: Run the full browser suite**

Run: `npx playwright test --config=playwright.config.ts`
Expected: 全部通过，包含新增的 `employees.spec.ts`。

- [ ] **Step 3: Verify docs**

Run: `npm run check:docs`
Expected: `fail 0`。

- [ ] **Step 4: Record the handoff**

In the final report list: baseline commit, final commit, files changed, checks run, and the unverified items: 真实控制面的员工运行（本地未启动控制面时只覆盖 mock）、真实模型调用与计费、Linux 工作区无关。Do not claim real-run verification.

- [ ] **Step 5: Commit any verification fixes**

If Step 1–3 required fixes, commit them with a focused message (`fix: ...`) before reporting.
