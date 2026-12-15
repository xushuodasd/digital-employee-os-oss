-- M8.1 应用市场 v1：应用详情元数据、版本、评价与试用。
-- 说明：目录（apps）为全局表；评价按租户隔离（org_id + RLS）。

ALTER TABLE apps
    ADD COLUMN IF NOT EXISTS tagline text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS summary text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS publisher text NOT NULL DEFAULT 'DEOS',
    ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'published',
    ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'free',
    ADD COLUMN IF NOT EXISTS price_cents integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS trial_days integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS sla text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS highlights text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS steps jsonb NOT NULL DEFAULT '[]',
    ADD COLUMN IF NOT EXISTS data_access text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'apps_status_check') THEN
        ALTER TABLE apps ADD CONSTRAINT apps_status_check
            CHECK (status IN ('published', 'hidden'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'apps_plan_check') THEN
        ALTER TABLE apps ADD CONSTRAINT apps_plan_check
            CHECK (plan IN ('free', 'trial', 'paid'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'apps_price_check') THEN
        ALTER TABLE apps ADD CONSTRAINT apps_price_check CHECK (price_cents >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'apps_trial_check') THEN
        ALTER TABLE apps ADD CONSTRAINT apps_trial_check
            CHECK (trial_days >= 0 AND trial_days <= 90);
    END IF;
END $$;

ALTER TABLE app_installs
    ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'free',
    ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

CREATE TABLE IF NOT EXISTS app_versions (
    app_id text NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    version text NOT NULL,
    changelog text NOT NULL DEFAULT '',
    released_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (app_id, version)
);

CREATE TABLE IF NOT EXISTS app_reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    app_id text NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, app_id, user_id)
);
CREATE INDEX IF NOT EXISTS app_reviews_app_idx ON app_reviews (org_id, app_id, updated_at DESC);

ALTER TABLE app_reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON app_reviews;
CREATE POLICY tenant_isolation ON app_reviews
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON app_reviews TO deos_app;
GRANT SELECT ON app_versions TO deos_app;

-- 目录元数据
UPDATE apps SET
    tagline = '全网标讯，第一时间找到能跟的单',
    summary = '采集公开招标公告，按租户画像评分、摘要、跟进，并能从标讯直接生成商机审批草稿。',
    publisher = 'DEOS',
    plan = 'free',
    price_cents = 0,
    trial_days = 0,
    sla = '99.9% 可用性',
    highlights = ARRAY['每天同步公开标讯并按匹配度排序', '每条标讯给出可解释的匹配理由', '一键生成商机草稿并进入审批'],
    steps = '[{"title":"选择画像","detail":"配置行业、区域与预算范围"},{"title":"自动匹配","detail":"采集器同步公告并计算匹配分"},{"title":"跟进闭环","detail":"标记状态、生成商机并提审批"}]'::jsonb,
    data_access = ARRAY['公开招标公告', '租户画像', '跟进记录'],
    version = '1.1.0',
    updated_at = now()
WHERE id = 'bid-radar';

UPDATE apps SET
    tagline = '所有 AI 动作，先审后发',
    summary = '把商机、合同、付款与数据导出纳入统一审批，高风险类型强制双人复核并全程留痕。',
    publisher = 'DEOS',
    plan = 'free',
    price_cents = 0,
    trial_days = 0,
    sla = '99.9% 可用性',
    highlights = ARRAY['或签/会签与审批事件完整留痕', '高风险类型强制双人复核', '租户可自定义高风险策略'],
    steps = '[{"title":"发起","detail":"填写类型、说明与审批人"},{"title":"决策","detail":"审批人通过或驳回并留下意见"},{"title":"归档","detail":"事件写入审计哈希链"}]'::jsonb,
    data_access = ARRAY['审批单', '审批事件', '审计日志'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'approval';

UPDATE apps SET
    tagline = '一句话生成可交付的演示',
    summary = '从大纲到排版再到 PPTX 导出，全部在浏览器完成，适合方案汇报与售前材料。',
    publisher = 'DEOS',
    plan = 'trial',
    price_cents = 0,
    trial_days = 14,
    sla = '99.5% 可用性',
    highlights = ARRAY['大纲、页面与主题一键生成', '浏览器内编辑与排版', '30 页 PPTX 秒级导出'],
    steps = '[{"title":"生成大纲","detail":"输入主题与页数"},{"title":"调整页面","detail":"编辑标题、要点与图表"},{"title":"导出分享","detail":"导出 PPTX 或生成分享稿"}]'::jsonb,
    data_access = ARRAY['演示文稿', '导出文件'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'deck';

UPDATE apps SET
    tagline = '把问题直接变成动作',
    summary = '面向全员的对话入口，可打开应用、查询业务数据，并把结果交给审批或工作流。',
    publisher = 'DEOS',
    plan = 'paid',
    price_cents = 9900,
    trial_days = 7,
    sla = '99.9% 可用性',
    highlights = ARRAY['自然语言打开应用与查询', '回答附 trace 与成本', '高风险动作自动转审批'],
    steps = '[{"title":"提问","detail":"描述目标或业务问题"},{"title":"路由","detail":"选择模型与工具链"},{"title":"行动","detail":"打开应用、生成草稿或提审批"}]'::jsonb,
    data_access = ARRAY['对话内容', '应用目录', '业务只读摘要'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'copilot';

UPDATE apps SET
    tagline = '数字员工的排班、日志与成本',
    summary = '统一查看数字员工的运行状态、任务记录与 token 成本，异常可追溯到单次运行。',
    publisher = 'DEOS',
    plan = 'paid',
    price_cents = 19900,
    trial_days = 0,
    sla = '99.9% 可用性',
    highlights = ARRAY['运行状态与历史任务', '单次运行日志与成本', '异常与失败重试记录'],
    steps = '[{"title":"创建员工","detail":"选择技能与模型"},{"title":"分配任务","detail":"按排班或手动触发"},{"title":"复盘","detail":"查看日志、成本与产物"}]'::jsonb,
    data_access = ARRAY['运行记录', '任务输入输出', '成本流水'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'agent-center';

UPDATE apps SET
    tagline = '把模型账单管住，省下的才是利润',
    summary = '模型目录、路由、预算、钱包与账单集中治理，成本异常可下钻到单次调用。',
    publisher = 'DEOS',
    plan = 'paid',
    price_cents = 29900,
    trial_days = 7,
    sla = '99.9% 可用性',
    highlights = ARRAY['模型目录与路由策略', '预算硬熔断与钱包冻结', '成本、毛利与对账看板'],
    steps = '[{"title":"接入模型","detail":"配置上游与价格"},{"title":"设置预算","detail":"按租户或应用限额"},{"title":"对账","detail":"核对账单与上游成本"}]'::jsonb,
    data_access = ARRAY['模型目录', '调用流水', '账单与预算'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'ai-governance';

INSERT INTO apps (
    id, name, version, type, category, icon, entry, permissions,
    tagline, summary, publisher, status, plan, price_cents, trial_days, sla,
    highlights, steps, data_access
)
VALUES (
    'app-store', '应用市场', '1.0.0', 'native', 'market', '/icons/app-store.svg', 'apps/app-store',
    ARRAY['app.read'],
    '发现、试用、安装企业应用',
    '浏览企业应用目录，查看权限、版本、定价与评价，安装后立即出现在启动台与程序坞。',
    'DEOS', 'published', 'free', 0, 0, '99.9% 可用性',
    ARRAY['统一查看能力、权限与定价', '安装后立即进入工作台', '版本更新与评价闭环'],
    '[{"title":"发现","detail":"按类别、评分与关键词筛选"},{"title":"评估","detail":"查看权限、数据访问与更新日志"},{"title":"安装","detail":"确认授权后安装到当前租户"}]'::jsonb,
    ARRAY['应用目录', '租户安装状态', '评价']
)
ON CONFLICT (id) DO UPDATE SET
    tagline = EXCLUDED.tagline,
    summary = EXCLUDED.summary,
    updated_at = now();

-- 每个应用至少有一个版本记录；标讯雷达提供 1.1.0 以演示升级。
INSERT INTO app_versions (app_id, version, changelog, released_at)
VALUES
    ('bid-radar', '1.0.0', '首个版本：公开标讯采集、匹配评分与摘要导出。', now() - interval '60 days'),
    ('bid-radar', '1.1.0', '新增商机草稿与审批联动，优化匹配理由展示。', now() - interval '3 days'),
    ('approval', '1.0.0', '首个版本：或签/会签、驳回、撤回与事件留痕。', now() - interval '60 days'),
    ('deck', '1.0.0', '首个版本：大纲生成、页面编辑与 PPTX 导出。', now() - interval '60 days'),
    ('copilot', '1.0.0', '首个版本：对话、打开应用与业务查询。', now() - interval '60 days'),
    ('agent-center', '1.0.0', '首个版本：数字员工运行状态、任务与成本。', now() - interval '60 days'),
    ('ai-governance', '1.0.0', '首个版本：模型目录、预算、钱包与账单。', now() - interval '60 days'),
    ('app-store', '1.0.0', '首个版本：应用详情、安装、版本与评价。', now() - interval '1 day')
ON CONFLICT (app_id, version) DO NOTHING;

-- 存量安装补齐套餐与试用期
UPDATE app_installs i SET
    plan = a.plan,
    trial_ends_at = CASE
        WHEN a.trial_days > 0 THEN i.installed_at + (a.trial_days || ' days')::interval
        ELSE NULL
    END
FROM apps a
WHERE a.id = i.app_id;

-- 应用市场是系统入口：为已有租户安装，避免出现无法进入商店的死循环
INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT o.id, 'app-store', '1.0.0', 'installed', ARRAY['app.read'], u.id, 'free'
FROM orgs o
JOIN LATERAL (
    SELECT id FROM users WHERE org_id = o.id ORDER BY created_at ASC, id ASC LIMIT 1
) u ON true
ON CONFLICT (org_id, app_id) DO NOTHING;

-- 演示租户的初始评价，便于看到评分与评价列表
INSERT INTO app_reviews (org_id, app_id, user_id, rating, comment)
VALUES
    ('00000000-0000-0000-0000-000000000001', 'bid-radar',
     '00000000-0000-0000-0000-000000000003', 5, '匹配理由清楚，跟进状态一眼能看到。'),
    ('00000000-0000-0000-0000-000000000001', 'deck',
     '00000000-0000-0000-0000-000000000002', 4, '导出的 PPTX 在 Office 里可正常编辑。')
ON CONFLICT (org_id, app_id, user_id) DO NOTHING;
