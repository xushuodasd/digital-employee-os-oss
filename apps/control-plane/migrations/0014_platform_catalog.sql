-- M8.3 应用下架开关：平台运营角色与全局目录状态管理。
-- 说明：platform 角色只允许访问 /v1/platform/** 目录管理端点，不参与租户业务。

INSERT INTO roles (id, name)
VALUES ('platform', 'Platform Operator')
ON CONFLICT DO NOTHING;

INSERT INTO orgs (id, name, slug, plan, isolation_level)
VALUES ('00000000-0000-0000-0000-000000000020', 'Platform', 'platform', 'internal', 'L1')
ON CONFLICT DO NOTHING;

INSERT INTO users (id, org_id, email, password_hash, display_name)
VALUES (
    '00000000-0000-0000-0000-000000000020',
    '00000000-0000-0000-0000-000000000020',
    'platform@deos.local',
    '$2a$10$06tQBQyOmJNVAjZAS8hrqeKl8wbQkfgy60H69ZYKTd3IGTTWXsQhS',
    'Platform Operator'
)
ON CONFLICT DO NOTHING;

INSERT INTO user_roles (user_id, role_id, org_id)
VALUES (
    '00000000-0000-0000-0000-000000000020',
    'platform',
    '00000000-0000-0000-0000-000000000020'
)
ON CONFLICT DO NOTHING;

-- 平台目录管理需要更新 apps.status；仅授予 UPDATE，不授予 INSERT/DELETE。
GRANT UPDATE ON apps TO deos_app;

INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT
    '00000000-0000-0000-0000-000000000020',
    'app-store',
    version,
    'installed',
    ARRAY['app.read'],
    '00000000-0000-0000-0000-000000000020',
    'free'
FROM apps
WHERE id = 'app-store'
ON CONFLICT (org_id, app_id) DO NOTHING;
