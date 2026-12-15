-- 核心最小化：租户默认只预装应用市场，其余应用全部在应用商店按需下载。
-- 应用业务数据不在此迁移中删除；租户重新安装后即可恢复访问。

-- 1. 确保每个租户都有应用市场入口，避免出现没有任何可用应用的桌面。
INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT o.id, a.id, a.version, 'installed', ARRAY['app.read'], u.id, 'free'
FROM orgs o
JOIN apps a ON a.id = 'app-store'
JOIN LATERAL (
    SELECT id FROM users WHERE org_id = o.id ORDER BY created_at ASC, id ASC LIMIT 1
) u ON true
ON CONFLICT (org_id, app_id) DO NOTHING;

-- 2. 清理历史默认安装，仅保留应用市场。
--    app_grants 通过 install_id 级联删除，重新安装时会重新授权。
DELETE FROM app_installs WHERE app_id <> 'app-store';
