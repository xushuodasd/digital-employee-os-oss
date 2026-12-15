-- M6.4 三员分立：系统管理员 / 安全管理员 / 审计管理员。
-- 角色只获得权限矩阵中的管理能力；登录与 bootstrap 强制三员互斥。
INSERT INTO roles (id, name)
VALUES
    ('sysadmin', 'System Administrator'),
    ('secadmin', 'Security Administrator'),
    ('auditadmin', 'Audit Administrator')
ON CONFLICT (id) DO NOTHING;
