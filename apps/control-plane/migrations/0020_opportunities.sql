-- M10.1 标讯到商机的闭环：商机、阶段推进与跟进活动。
-- 商机按租户隔离；source_type/source_id 记录来源（bid 或 manual），
-- 同一租户同一来源只允许一条商机，避免重复转换。

CREATE TABLE IF NOT EXISTS opportunities (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    title text NOT NULL,
    customer text NOT NULL DEFAULT '',
    region text NOT NULL DEFAULT '',
    stage text NOT NULL DEFAULT 'lead'
        CHECK (stage IN ('lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost')),
    amount_yuan bigint NOT NULL DEFAULT 0 CHECK (amount_yuan >= 0),
    probability integer NOT NULL DEFAULT 10 CHECK (probability BETWEEN 0 AND 100),
    owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
    source_type text NOT NULL DEFAULT 'manual',
    source_id text NOT NULL DEFAULT '',
    expected_close_at timestamptz,
    next_action_at timestamptz,
    note text NOT NULL DEFAULT '',
    lost_reason text NOT NULL DEFAULT '',
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
);

CREATE INDEX IF NOT EXISTS opportunities_org_idx
    ON opportunities (org_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS opportunities_stage_idx
    ON opportunities (org_id, stage);

-- 同一来源只允许转换一次；manual 商机没有来源，不参与唯一约束。
CREATE UNIQUE INDEX IF NOT EXISTS opportunities_source_uniq
    ON opportunities (org_id, source_type, source_id)
    WHERE source_id <> '';

CREATE TABLE IF NOT EXISTS opportunity_activities (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    opportunity_id uuid NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    kind text NOT NULL DEFAULT 'note'
        CHECK (kind IN ('note', 'call', 'visit', 'meeting', 'email', 'stage')),
    content text NOT NULL DEFAULT '',
    from_stage text NOT NULL DEFAULT '',
    to_stage text NOT NULL DEFAULT '',
    actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS opportunity_activities_opp_idx
    ON opportunity_activities (org_id, opportunity_id, occurred_at DESC);

ALTER TABLE opportunities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON opportunities;
CREATE POLICY tenant_isolation ON opportunities
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON opportunities TO deos_app;

ALTER TABLE opportunity_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON opportunity_activities;
CREATE POLICY tenant_isolation ON opportunity_activities
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON opportunity_activities TO deos_app;

-- 商机管理应用进入应用目录，并在演示租户默认安装。
INSERT INTO apps (id, name, version, type, category, icon, entry, permissions)
VALUES (
    'opportunities',
    '商机管理',
    '1.0.0',
    'native',
    'sales',
    '/icons/opportunities.svg',
    'apps/opportunities',
    ARRAY['opportunity.read', 'opportunity.write']
)
ON CONFLICT (id) DO NOTHING;

UPDATE apps SET
    tagline = '从标讯到签约，一条漏斗看清',
    summary = '把标讯转成商机，按阶段推进并记录每次跟进，实时查看漏斗、加权金额与赢单率。',
    publisher = 'DEOS',
    plan = 'free',
    price_cents = 0,
    trial_days = 0,
    sla = '99.9% 可用性',
    highlights = ARRAY['标讯一键转商机，来源可追溯', '阶段看板与加权金额预测', '跟进活动时间线完整留痕'],
    steps = '[{"title":"识别","detail":"从标讯转换或手工新建商机"},{"title":"推进","detail":"按阶段移动并记录跟进"},{"title":"复盘","detail":"查看漏斗、赢单率与人均产出"}]'::jsonb,
    data_access = ARRAY['商机', '跟进活动', '标讯来源'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'opportunities';

INSERT INTO app_versions (app_id, version, changelog, released_at)
VALUES (
    'opportunities',
    '1.0.0',
    '首个版本：标讯转商机、阶段看板、跟进活动与漏斗统计。',
    now()
)
ON CONFLICT (app_id, version) DO NOTHING;

INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT o.id, 'opportunities', '1.0.0', 'installed',
       ARRAY['opportunity.read', 'opportunity.write'], u.id, 'free'
FROM orgs o
JOIN LATERAL (
    SELECT id FROM users WHERE org_id = o.id ORDER BY created_at ASC, id ASC LIMIT 1
) u ON true
WHERE o.id = '00000000-0000-0000-0000-000000000001'
ON CONFLICT (org_id, app_id) DO NOTHING;

-- 演示商机：覆盖进行中与已赢单，便于直接看到漏斗与赢单率。
INSERT INTO opportunities (
    id, org_id, title, customer, region, stage, amount_yuan, probability,
    owner_id, source_type, source_id, expected_close_at, next_action_at,
    note, created_by, created_at, updated_at, closed_at
)
VALUES
    (
        '10000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000001',
        '某市政务云 AI 中台建设项目',
        '某市大数据局',
        '浙江·杭州',
        'negotiation',
        8600000,
        70,
        '00000000-0000-0000-0000-000000000002',
        'bid',
        'demo:1',
        now() + interval '21 days',
        now() + interval '2 days',
        '已完成技术方案澄清，等待商务报价确认。',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '5 days',
        now() - interval '6 hours',
        NULL
    ),
    (
        '10000000-0000-0000-0000-000000000002',
        '00000000-0000-0000-0000-000000000001',
        '省级政策计算器与惠企服务平台',
        '某省工信厅',
        '江苏·南京',
        'proposal',
        4200000,
        50,
        '00000000-0000-0000-0000-000000000002',
        'bid',
        'demo:2',
        now() + interval '35 days',
        now() + interval '1 day',
        '方案初稿已提交，等待客户反馈评审时间。',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '3 days',
        now() - interval '1 day',
        NULL
    ),
    (
        '10000000-0000-0000-0000-000000000003',
        '00000000-0000-0000-0000-000000000001',
        '国企供应链风险监测系统',
        '某大型能源集团',
        '北京',
        'qualified',
        3000000,
        30,
        '00000000-0000-0000-0000-000000000002',
        'bid',
        'demo:3',
        now() + interval '45 days',
        now() + interval '3 days',
        '与客户数据团队完成首次需求访谈。',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '2 days',
        now() - interval '2 days',
        NULL
    ),
    (
        '10000000-0000-0000-0000-000000000004',
        '00000000-0000-0000-0000-000000000001',
        '集团数据治理与指标平台',
        '某制造集团',
        '广东·深圳',
        'won',
        5200000,
        100,
        '00000000-0000-0000-0000-000000000002',
        'manual',
        '',
        now() - interval '10 days',
        NULL,
        '已签约，进入交付阶段。',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '60 days',
        now() - interval '10 days',
        now() - interval '10 days'
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO opportunity_activities (
    id, org_id, opportunity_id, kind, content, from_stage, to_stage, actor_id, occurred_at
)
VALUES
    (
        '20000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000001',
        'stage',
        '技术方案通过初审',
        'proposal',
        'negotiation',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '6 hours'
    ),
    (
        '20000000-0000-0000-0000-000000000002',
        '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000001',
        'meeting',
        '与客户技术负责人澄清数据接入范围',
        '',
        '',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '2 days'
    ),
    (
        '20000000-0000-0000-0000-000000000003',
        '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000002',
        'note',
        '方案初稿已发送，等待评审排期',
        '',
        '',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '1 day'
    ),
    (
        '20000000-0000-0000-0000-000000000004',
        '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000003',
        'visit',
        '首次需求访谈，确认监测范围与数据源',
        '',
        '',
        '00000000-0000-0000-0000-000000000002',
        now() - interval '2 days'
    )
ON CONFLICT (id) DO NOTHING;
