-- 本地试点目录：远程演示应用。
-- 以表所有者身份对本地数据库执行，例如：
--   psql "postgres://deos:deos@localhost:5432/deos?sslmode=disable" -f deploy/local/seed-remote-demo.sql
-- 不要把它放进迁移，避免生产环境出现指向本机地址的演示应用。
INSERT INTO apps (
    id, name, version, type, category, icon, entry, permissions,
    tagline, summary, publisher, status, plan, distribution
) VALUES (
    'remote-demo', '远程演示', '0.1.0', 'remote', 'demo', '/icons/app-store.svg',
    'http://127.0.0.1:5173/remote-apps/demo/index.html', ARRAY['host.notify', 'host.close'],
    '在隔离沙箱中运行的远程应用示例',
    '用于验证远程应用握手、权限桥和审计的本地演示应用。',
    'DEOS', 'published', 'free', 'remote'
)
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    version = EXCLUDED.version,
    type = EXCLUDED.type,
    category = EXCLUDED.category,
    icon = EXCLUDED.icon,
    entry = EXCLUDED.entry,
    permissions = EXCLUDED.permissions,
    tagline = EXCLUDED.tagline,
    summary = EXCLUDED.summary,
    status = EXCLUDED.status,
    plan = EXCLUDED.plan,
    distribution = EXCLUDED.distribution;

INSERT INTO app_versions (app_id, version, changelog)
VALUES ('remote-demo', '0.1.0', '试点版本：握手、通知与关闭。')
ON CONFLICT (app_id, version) DO NOTHING;
