-- M10.5 经营看板：把看板注册为原生应用，并在演示租户默认安装。
-- 看板只读聚合，不新增业务表；数据来自商机、账单、员工运行、审批与标讯跟进。

INSERT INTO apps (id, name, version, type, category, icon, entry, permissions)
VALUES (
    'dashboard',
    '经营看板',
    '1.0.0',
    'native',
    'analytics',
    '/icons/dashboard.svg',
    'apps/dashboard',
    ARRAY['dashboard.read']
)
ON CONFLICT (id) DO NOTHING;

UPDATE apps SET
    tagline = '一屏看清销售、成本与协作效率',
    summary = '聚合商机漏斗、区间赢单、AI 成本、数字员工运行、审批效率与标讯跟进，按近 7/30/90 天查看趋势与风险。',
    publisher = 'DEOS',
    plan = 'free',
    price_cents = 0,
    trial_days = 0,
    sla = '99.9% 可用性',
    highlights = ARRAY[
        '销售管道与区间成交结果分开呈现',
        'AI 成本、上游成本与毛利一屏掌握',
        '审批超时与跟进逾期自动列为风险'
    ],
    steps = '[{"title":"选范围","detail":"切换近 7/30/90 天"},{"title":"看趋势","detail":"对比赢单、成本与审批决策"},{"title":"处理风险","detail":"打开超时审批与逾期跟进"}]'::jsonb,
    data_access = ARRAY['商机', '跟进活动', '账单', '员工运行', '审批', '标讯跟进'],
    version = '1.0.0',
    updated_at = now()
WHERE id = 'dashboard';

INSERT INTO app_versions (app_id, version, changelog, released_at)
VALUES (
    'dashboard',
    '1.0.0',
    '首个版本：销售经营、AI 成本、审批效率与活动量经营看板。',
    now()
)
ON CONFLICT (app_id, version) DO NOTHING;

INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT o.id, 'dashboard', '1.0.0', 'installed',
       ARRAY['dashboard.read'], u.id, 'free'
FROM orgs o
JOIN LATERAL (
    SELECT id FROM users WHERE org_id = o.id ORDER BY created_at ASC, id ASC LIMIT 1
) u ON true
WHERE o.id = '00000000-0000-0000-0000-000000000001'
ON CONFLICT (org_id, app_id) DO NOTHING;
