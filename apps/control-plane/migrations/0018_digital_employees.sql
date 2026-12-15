-- M9.3 数字员工与运行记录：员工按组织隔离，运行记录保留输入、输出、用量、成本与工具轨迹。
-- 定时排班使用 5 段 cron 表达式 + 时区；next_run_at 由服务端计算，调度器只消费到期任务。
-- 员工属于组织，不按个人隔离；负责人 owner_id 决定定时运行消耗哪个账号的额度与预算。

CREATE TABLE IF NOT EXISTS digital_employees (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name text NOT NULL,
    role_title text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    model text NOT NULL DEFAULT 'deos-fast',
    system_prompt text NOT NULL DEFAULT '',
    instruction text NOT NULL DEFAULT '',
    tools text[] NOT NULL DEFAULT '{}',
    schedule text NOT NULL DEFAULT '',
    timezone text NOT NULL DEFAULT 'Asia/Shanghai',
    enabled boolean NOT NULL DEFAULT true,
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    next_run_at timestamptz,
    last_run_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_employees_org_idx
    ON digital_employees (org_id, created_at DESC);

-- 调度器跨租户扫描到期员工时使用；只包含启用且配置了排班的行。
CREATE INDEX IF NOT EXISTS digital_employees_due_idx
    ON digital_employees (next_run_at)
    WHERE enabled AND schedule <> '';

CREATE TABLE IF NOT EXISTS employee_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    employee_id uuid NOT NULL REFERENCES digital_employees(id) ON DELETE CASCADE,
    trigger text NOT NULL CHECK (trigger IN ('manual', 'schedule')),
    status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'skipped')),
    input text NOT NULL DEFAULT '',
    output text NOT NULL DEFAULT '',
    error_message text NOT NULL DEFAULT '',
    prompt_tokens integer NOT NULL DEFAULT 0,
    completion_tokens integer NOT NULL DEFAULT 0,
    cost_micros bigint NOT NULL DEFAULT 0,
    steps jsonb NOT NULL DEFAULT '[]'::jsonb,
    trace_id text NOT NULL DEFAULT '',
    requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS employee_runs_employee_idx
    ON employee_runs (org_id, employee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS employee_runs_org_idx
    ON employee_runs (org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS employee_runs_status_idx
    ON employee_runs (status, created_at)
    WHERE status IN ('queued', 'running');

ALTER TABLE digital_employees ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON digital_employees;
CREATE POLICY tenant_isolation ON digital_employees
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON digital_employees TO deos_app;

ALTER TABLE employee_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON employee_runs;
CREATE POLICY tenant_isolation ON employee_runs
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON employee_runs TO deos_app;

-- demo 租户的示例员工，便于首次打开员工中心就能看到真实排班与运行历史。
INSERT INTO digital_employees (
    id, org_id, name, role_title, description, model, system_prompt, instruction,
    tools, schedule, timezone, enabled, owner_id, next_run_at, last_run_at, created_at, updated_at
)
VALUES
    (
        '00000000-0000-0000-0000-00000000e001',
        '00000000-0000-0000-0000-000000000001',
        '标讯监控员',
        '标讯监控员',
        '每个工作日早上扫描公开标讯，挑出与政务云、数据治理相关的高匹配机会。',
        'deos-fast',
        '你是标讯监控员。请用中文输出，只基于工具返回的数据，不要编造项目或金额。',
        '检索最近的 AI、政务云、数据治理标讯，按匹配度给出 3 条重点机会与跟进建议。',
        '{bids.search}',
        '0 9 * * 1-5',
        'Asia/Shanghai',
        true,
        '00000000-0000-0000-0000-000000000002',
        now() + interval '1 day',
        now() - interval '2 hours',
        now() - interval '20 days',
        now() - interval '2 hours'
    ),
    (
        '00000000-0000-0000-0000-00000000e002',
        '00000000-0000-0000-0000-000000000001',
        '政策匹配员',
        '政策匹配员',
        '按企业画像匹配惠企政策，输出可申报清单与截止时间。',
        'deos-fast',
        '你是政策匹配员。请用中文输出，说明匹配理由，并标注需要人工核实的字段。',
        '整理当前可申报的惠企政策，按截止时间排序，给出 3 条优先申报建议。',
        '{bids.search,approvals.list}',
        '',
        'Asia/Shanghai',
        true,
        '00000000-0000-0000-0000-000000000002',
        NULL,
        now() - interval '1 day',
        now() - interval '15 days',
        now() - interval '1 day'
    ),
    (
        '00000000-0000-0000-0000-00000000e003',
        '00000000-0000-0000-0000-000000000001',
        '周报助理',
        '周报助理',
        '每周五汇总标讯与审批进展，生成可直接分发的周报草稿。',
        'deos-reason',
        '你是周报助理。请用中文输出结构化的周报：本周进展、风险、下周计划，不要编造数据。',
        '汇总本周标讯与审批进展，生成 3 个进展、2 个风险和下周计划的周报草稿。',
        '{bids.search,approvals.list}',
        '0 18 * * 5',
        'Asia/Shanghai',
        true,
        '00000000-0000-0000-0000-000000000002',
        now() + interval '2 days',
        now() - interval '5 days',
        now() - interval '30 days',
        now() - interval '5 days'
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO employee_runs (
    id, org_id, employee_id, trigger, status, input, output, error_message,
    prompt_tokens, completion_tokens, cost_micros, steps, trace_id, requested_by,
    started_at, finished_at, created_at
)
VALUES
    (
        '00000000-0000-0000-0000-00000000f001',
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-00000000e001',
        'schedule',
        'succeeded',
        '检索最近的 AI、政务云、数据治理标讯，按匹配度给出 3 条重点机会与跟进建议。',
        '今日共检索到 12 条标讯，3 条高匹配：政务云 AI 中台（预算 860 万）、政策计算器平台（420 万）、数据治理平台升级。建议优先跟进前两条，并在本周内完成商机立项。',
        '',
        860, 420, 3860,
        '[{"at":"2026-11-26T01:00:05Z","kind":"tool","tool":"bids.search","status":"executed","detail":"返回 3 条高匹配标讯"}]'::jsonb,
        'seed-run-1',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '2 hours' - interval '9 seconds',
        now() - interval '2 hours',
        now() - interval '2 hours'
    ),
    (
        '00000000-0000-0000-0000-00000000f002',
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-00000000e001',
        'manual',
        'failed',
        '检索最近的 AI 标讯并总结',
        '',
        'AI 网关超时，请稍后重试',
        120, 0, 480,
        '[]'::jsonb,
        'seed-run-2',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '1 day' - interval '20 seconds',
        now() - interval '1 day',
        now() - interval '1 day'
    ),
    (
        '00000000-0000-0000-0000-00000000f003',
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-00000000e002',
        'manual',
        'succeeded',
        '整理当前可申报的惠企政策，按截止时间排序，给出 3 条优先申报建议。',
        '当前可申报政策 5 项，建议优先申报研发费用加计扣除、专精特新奖励与数字化改造补贴；其中数字化改造补贴需在 12 月 10 日前提交材料。',
        '',
        640, 260, 2680,
        '[]'::jsonb,
        'seed-run-3',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '1 day' - interval '11 seconds',
        now() - interval '1 day',
        now() - interval '1 day'
    ),
    (
        '00000000-0000-0000-0000-00000000f004',
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-00000000e003',
        'schedule',
        'succeeded',
        '汇总本周标讯与审批进展，生成 3 个进展、2 个风险和下周计划的周报草稿。',
        '本周进展：新增标讯 12 条、完成 2 个商机立项、审批平均时长缩短到 4 小时。风险：数据治理平台预算未确认、政务云项目竞争对手报价偏低。下周计划：完成 3 次客户拜访并提交 2 份方案。',
        '',
        980, 520, 4380,
        '[{"at":"2026-11-21T10:00:04Z","kind":"tool","tool":"bids.search","status":"executed","detail":"返回 12 条本周标讯"},{"at":"2026-11-21T10:00:06Z","kind":"tool","tool":"approvals.list","status":"executed","detail":"返回 6 条审批记录"}]'::jsonb,
        'seed-run-4',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '5 days' - interval '12 seconds',
        now() - interval '5 days',
        now() - interval '5 days'
    )
ON CONFLICT (id) DO NOTHING;
