-- M10.6 汇报生产：经营周报/月报的定时生成、模板编排、导出与飞书分发。
-- 报表指标复用 M10.5 经营看板口径，按 Asia/Shanghai 自然周/自然月取上一个完整周期。

CREATE TABLE IF NOT EXISTS report_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'all',
    sections text[] NOT NULL DEFAULT '{}',
    is_default boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT report_templates_kind_check CHECK (kind IN ('weekly', 'monthly', 'manual', 'all'))
);

CREATE UNIQUE INDEX IF NOT EXISTS report_templates_org_name_idx
    ON report_templates (org_id, lower(name));

-- 同一租户同一汇报类型最多一个默认模板。
CREATE UNIQUE INDEX IF NOT EXISTS report_templates_default_idx
    ON report_templates (org_id, kind)
    WHERE is_default;

CREATE TABLE IF NOT EXISTS reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind text NOT NULL,
    period_start timestamptz NOT NULL,
    period_end timestamptz NOT NULL,
    period_label text NOT NULL DEFAULT '',
    title text NOT NULL,
    status text NOT NULL DEFAULT 'ready',
    template_id uuid REFERENCES report_templates(id) ON DELETE SET NULL,
    summary text NOT NULL DEFAULT '',
    metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
    content jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    error text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT reports_kind_check CHECK (kind IN ('weekly', 'monthly', 'manual')),
    CONSTRAINT reports_status_check CHECK (status IN ('ready', 'failed'))
);

-- 定时汇报按周期幂等：同一租户、同一类型、同一周期只生成一份。
CREATE UNIQUE INDEX IF NOT EXISTS reports_scheduled_period_idx
    ON reports (org_id, kind, period_start)
    WHERE kind IN ('weekly', 'monthly');

CREATE INDEX IF NOT EXISTS reports_org_created_idx
    ON reports (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS report_channels (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name text NOT NULL,
    type text NOT NULL DEFAULT 'feishu_webhook',
    target_url text NOT NULL,
    secret text NOT NULL DEFAULT '',
    enabled boolean NOT NULL DEFAULT true,
    last_delivery_at timestamptz,
    last_status integer NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT report_channels_type_check CHECK (type IN ('feishu_webhook'))
);

CREATE UNIQUE INDEX IF NOT EXISTS report_channels_org_name_idx
    ON report_channels (org_id, lower(name));

CREATE TABLE IF NOT EXISTS report_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    report_id uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    channel_id uuid NOT NULL REFERENCES report_channels(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'pending',
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT report_deliveries_status_check CHECK (status IN ('pending', 'sent', 'failed'))
);

CREATE INDEX IF NOT EXISTS report_deliveries_report_idx
    ON report_deliveries (org_id, report_id, created_at DESC);

CREATE INDEX IF NOT EXISTS report_deliveries_retry_idx
    ON report_deliveries (status, next_attempt_at)
    WHERE status IN ('pending', 'failed');

CREATE TABLE IF NOT EXISTS report_schedules (
    org_id uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    weekly_enabled boolean NOT NULL DEFAULT true,
    monthly_enabled boolean NOT NULL DEFAULT true,
    timezone text NOT NULL DEFAULT 'Asia/Shanghai',
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE report_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS report_templates_tenant ON report_templates;
CREATE POLICY report_templates_tenant ON report_templates
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON report_templates TO deos_app;

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reports_tenant ON reports;
CREATE POLICY reports_tenant ON reports
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON reports TO deos_app;

ALTER TABLE report_channels ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS report_channels_tenant ON report_channels;
CREATE POLICY report_channels_tenant ON report_channels
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON report_channels TO deos_app;

ALTER TABLE report_deliveries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS report_deliveries_tenant ON report_deliveries;
CREATE POLICY report_deliveries_tenant ON report_deliveries
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON report_deliveries TO deos_app;

ALTER TABLE report_schedules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS report_schedules_tenant ON report_schedules;
CREATE POLICY report_schedules_tenant ON report_schedules
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON report_schedules TO deos_app;

-- 汇报中心注册为原生应用，并在演示租户默认安装。
INSERT INTO apps (id, name, version, type, category, icon, entry, permissions)
VALUES (
    'report',
    '汇报中心',
    '1.0.0',
    'native',
    'analytics',
    '/icons/report.svg',
    'apps/report',
    ARRAY['report.read', 'report.manage']
)
ON CONFLICT (id) DO NOTHING;

UPDATE apps SET
    tagline = '周报月报自动生成，飞书一键送达',
    summary = '复用经营看板口径，按自然周/月生成经营汇报，支持模板编排、Markdown 导出、打印与飞书群推送，并保留投递记录。',
    publisher = 'DEOS',
    plan = 'free',
    price_cents = 0,
    trial_days = 0,
    sla = '99.9% 可用性',
    highlights = ARRAY[
        '上周周报与上月月报自动生成',
        '模板决定板块顺序与呈现范围',
        '导出 Markdown、打印或推送飞书群'
    ],
    steps = '[{"title":"定周期","detail":"启用周报/月报或手动选日期"},{"title":"编排模板","detail":"选择核心指标、销售、成本、风险等板块"},{"title":"生成分发","detail":"生成后导出、打印或推送飞书"}]'::jsonb,
    data_access = ARRAY['经营看板聚合', '汇报模板', '飞书群 Webhook'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'report';

INSERT INTO app_versions (app_id, version, changelog, released_at)
VALUES (
    'report',
    '1.0.0',
    '首个版本：经营周报/月报定时生成、模板编排、Markdown 导出与飞书群投递。',
    now()
)
ON CONFLICT (app_id, version) DO NOTHING;

INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT o.id, 'report', '1.0.0', 'installed',
       ARRAY['report.read', 'report.manage'], u.id, 'free'
FROM orgs o
JOIN LATERAL (
    SELECT id FROM users WHERE org_id = o.id ORDER BY created_at ASC, id ASC LIMIT 1
) u ON true
WHERE o.id = '00000000-0000-0000-0000-000000000001'
ON CONFLICT (org_id, app_id) DO NOTHING;

-- 每个租户预置通用模板与汇报设置；模板板块顺序与 Go 侧默认值一致。
INSERT INTO report_templates (org_id, name, kind, sections, is_default)
SELECT o.id, '默认经营汇报模板', 'all',
       ARRAY['kpi', 'sales', 'cost', 'approvals', 'risks', 'activity', 'conclusion'],
       true
FROM orgs o
ON CONFLICT DO NOTHING;

INSERT INTO report_schedules (org_id, weekly_enabled, monthly_enabled, timezone)
SELECT o.id, true, true, 'Asia/Shanghai'
FROM orgs o
ON CONFLICT (org_id) DO NOTHING;
