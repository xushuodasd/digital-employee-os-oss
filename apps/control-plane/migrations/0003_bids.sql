-- M3: 标讯雷达数据模型
-- 公告为全局数据；组织画像与跟进按租户隔离。

CREATE TABLE IF NOT EXISTS bid_notices (
    id text PRIMARY KEY,
    source text NOT NULL,
    external_id text NOT NULL,
    notice_type text NOT NULL,
    title text NOT NULL,
    buyer text NOT NULL DEFAULT '',
    region text NOT NULL DEFAULT '',
    budget_yuan bigint,
    deadline_at timestamptz,
    published_at timestamptz NOT NULL,
    url text NOT NULL DEFAULT '',
    summary text NOT NULL DEFAULT '',
    content text NOT NULL DEFAULT '',
    raw_hash text NOT NULL DEFAULT '',
    fetched_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source, external_id)
);

CREATE INDEX IF NOT EXISTS bid_notices_published_idx ON bid_notices (published_at DESC);
CREATE INDEX IF NOT EXISTS bid_notices_type_idx ON bid_notices (notice_type);

CREATE TABLE IF NOT EXISTS bid_profiles (
    org_id uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    keywords text[] NOT NULL DEFAULT '{}',
    regions text[] NOT NULL DEFAULT '{}',
    budget_min_yuan bigint,
    budget_max_yuan bigint,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bid_follows (
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    notice_id text NOT NULL REFERENCES bid_notices(id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('following', 'ignored')),
    note text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, notice_id)
);

ALTER TABLE bid_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE bid_follows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON bid_profiles;
CREATE POLICY tenant_isolation ON bid_profiles
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON bid_follows;
CREATE POLICY tenant_isolation ON bid_follows
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bid_notices, bid_profiles, bid_follows TO deos_app;

-- demo 租户的默认匹配画像
INSERT INTO bid_profiles (org_id, keywords, regions, budget_min_yuan, budget_max_yuan)
VALUES (
    '00000000-0000-0000-0000-000000000001',
    ARRAY['AI', '人工智能', '政务', '数据', '平台', '监测', '工单', '政策', '云'],
    ARRAY['浙江', '江苏', '上海', '广东', '北京', '四川'],
    500000,
    10000000
)
ON CONFLICT (org_id) DO NOTHING;

-- 离线演示数据；collector 会用真实公告按 (source, external_id) 增量合并。
INSERT INTO bid_notices (
    id, source, external_id, notice_type, title, buyer, region,
    budget_yuan, deadline_at, published_at, url, summary, content, raw_hash
)
VALUES
    (
        'demo:1', 'demo', '1', '公开招标',
        '某市政务云 AI 中台建设项目', '某市大数据局', '浙江·杭州',
        8600000, now() + interval '6 hours', now() - interval '2 hours', '',
        '项目包含 AI 中台、数据治理和智能问答，预算与政务云产品匹配。',
        '', 'demo-1'
    ),
    (
        'demo:2', 'demo', '2', '公开招标',
        '省级政策计算器与惠企服务平台', '某省工信厅', '江苏·南京',
        4200000, now() + interval '1 day', now() - interval '4 hours', '',
        '需要政策匹配、企业画像和申报提醒，和政策匹配应用能力重合度高。',
        '', 'demo-2'
    ),
    (
        'demo:3', 'demo', '3', '竞争性磋商',
        '国企供应链风险监测系统', '某大型能源集团', '北京',
        3000000, now() + interval '3 days', now() - interval '1 day', '',
        '需要供应商风险、舆情监测和预警，数据采集能力可以复用。',
        '', 'demo-3'
    ),
    (
        'demo:4', 'demo', '4', '公开招标',
        '产业园区招商数字化平台', '某高新区管委会', '广东·深圳',
        2600000, now() + interval '5 days', now() - interval '1 day', '',
        '招商线索、企业画像、政策匹配是核心模块，可复用 G 端企业库。',
        '', 'demo-4'
    ),
    (
        'demo:5', 'demo', '5', '竞争性谈判',
        '集团财务共享中心 RPA 升级', '某制造集团', '上海',
        1800000, now() + interval '6 days', now() - interval '2 days', '',
        '偏 RPA 与财务流程，和现有产品匹配度一般，可作为合作机会。',
        '', 'demo-5'
    ),
    (
        'demo:6', 'demo', '6', '公开招标',
        '12345 热线智能工单分拨', '某市政务服务中心', '四川·成都',
        1500000, now() + interval '8 days', now() - interval '2 days', '',
        '工单分类、派单、回访与政务工单应用高度匹配。',
        '', 'demo-6'
    )
ON CONFLICT (source, external_id) DO NOTHING;
