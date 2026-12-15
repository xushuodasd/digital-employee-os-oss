-- M10.4 权限深化：权限点、自定义角色、成员数据范围、临时授权与到期回收。
-- 系统角色的权限目录以 Go 侧 domain/permissions.go 为准；roles.permissions 只存储租户自定义角色的权限点。

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS data_scope text NOT NULL DEFAULT 'all';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_data_scope_check;
ALTER TABLE users
    ADD CONSTRAINT users_data_scope_check CHECK (data_scope IN ('all', 'department', 'self'));

ALTER TABLE roles
    ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES orgs(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS permissions text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 内置角色保持全局可见且不可编辑；org_id 为空表示系统角色。
UPDATE roles SET is_system = true, org_id = NULL WHERE org_id IS NULL;

ALTER TABLE user_roles
    ADD COLUMN IF NOT EXISTS expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS granted_by uuid,
    ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS user_roles_expires_idx
    ON user_roles (expires_at)
    WHERE expires_at IS NOT NULL;

-- 自定义角色需要按租户隔离；系统角色对所有租户只读可见。
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS role_scope ON roles;
CREATE POLICY role_scope ON roles
    USING (
        org_id IS NULL
        OR org_id = nullif(current_setting('app.org_id', true), '')::uuid
    )
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON roles TO deos_app;

-- 登录发生在拿到租户上下文之前，继续用 SECURITY DEFINER 函数。
-- 新增返回：自定义角色权限点、部门、数据范围、临时授权最早到期时间。
-- 角色与权限只统计未过期的临时授权，保证到期后重新登录即失去权限。
DROP FUNCTION IF EXISTS auth_login_lookup(text);

CREATE FUNCTION auth_login_lookup(p_email text)
RETURNS TABLE (
    user_id uuid,
    org_id uuid,
    email text,
    display_name text,
    password_hash text,
    roles text[],
    role_permissions text[],
    department text,
    data_scope text,
    roles_valid_until timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH active_roles AS (
        SELECT ur.user_id,
               ur.role_id,
               ur.expires_at
        FROM user_roles ur
        JOIN users u ON u.id = ur.user_id
        WHERE lower(u.email) = lower(p_email)
          AND u.status = 'active'
          AND (ur.expires_at IS NULL OR ur.expires_at > now())
    ),
    effective AS (
        SELECT ar.user_id,
               array_agg(ar.role_id ORDER BY ar.role_id) AS roles,
               min(ar.expires_at) AS min_expires_at,
               bool_or(ar.expires_at IS NULL) AS has_permanent
        FROM active_roles ar
        GROUP BY ar.user_id
    ),
    perms AS (
        SELECT ar.user_id,
               COALESCE(array_agg(DISTINCT p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
        FROM active_roles ar
        LEFT JOIN roles r ON r.id = ar.role_id
        LEFT JOIN LATERAL unnest(r.permissions) AS p(permission) ON true
        GROUP BY ar.user_id
    )
    SELECT u.id,
           u.org_id,
           u.email,
           u.display_name,
           u.password_hash,
           COALESCE(e.roles, '{}') AS roles,
           COALESCE(pm.permissions, '{}') AS role_permissions,
           u.department,
           u.data_scope,
           CASE WHEN e.has_permanent THEN NULL ELSE e.min_expires_at END AS roles_valid_until
    FROM users u
    LEFT JOIN effective e ON e.user_id = u.id
    LEFT JOIN perms pm ON pm.user_id = u.id
    WHERE lower(u.email) = lower(p_email)
      AND u.status = 'active'
$$;

GRANT EXECUTE ON FUNCTION auth_login_lookup(text) TO deos_app;

-- 个人访问令牌每次请求都会解析，因此这里直接按当前时间过滤临时授权，
-- 到期后无需等待 JWT TTL 就会失去角色与权限。
DROP FUNCTION IF EXISTS deos_resolve_pat(text);

CREATE FUNCTION deos_resolve_pat(p_token_hash text)
RETURNS TABLE (
    token_id uuid,
    org_id uuid,
    user_id uuid,
    name text,
    scopes text[],
    roles text[],
    role_permissions text[],
    department text,
    data_scope text,
    roles_valid_until timestamptz,
    expires_at timestamptz,
    daily_task_limit integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RETURN QUERY
    WITH touched AS (
        UPDATE personal_access_tokens p
        SET last_used_at = now()
        WHERE p.token_hash = p_token_hash
          AND p.revoked_at IS NULL
          AND (p.expires_at IS NULL OR p.expires_at > now())
        RETURNING p.id, p.org_id, p.user_id, p.name, p.scopes, p.expires_at, p.daily_task_limit
    ),
    active_roles AS (
        SELECT t.id AS token_id,
               ur.role_id,
               ur.expires_at
        FROM touched t
        JOIN user_roles ur
          ON ur.user_id = t.user_id
         AND ur.org_id = t.org_id
         AND (ur.expires_at IS NULL OR ur.expires_at > now())
    ),
    aggregated AS (
        SELECT ar.token_id,
               array_agg(ar.role_id ORDER BY ar.role_id) AS roles,
               min(ar.expires_at) AS min_expires_at,
               bool_or(ar.expires_at IS NULL) AS has_permanent,
               COALESCE(
                   array_agg(DISTINCT p.permission) FILTER (WHERE p.permission IS NOT NULL),
                   '{}'
               ) AS permissions
        FROM active_roles ar
        LEFT JOIN roles r ON r.id = ar.role_id
        LEFT JOIN LATERAL unnest(r.permissions) AS p(permission) ON true
        GROUP BY ar.token_id
    )
    SELECT t.id,
           t.org_id,
           t.user_id,
           t.name,
           t.scopes,
           COALESCE(a.roles, '{}'),
           COALESCE(a.permissions, '{}'),
           u.department,
           u.data_scope,
           CASE WHEN a.has_permanent THEN NULL ELSE a.min_expires_at END,
           t.expires_at,
           t.daily_task_limit
    FROM touched t
    JOIN users u ON u.id = t.user_id
    LEFT JOIN aggregated a ON a.token_id = t.id;
END
$$;

GRANT EXECUTE ON FUNCTION deos_resolve_pat(text) TO deos_app;

-- 演示用自定义角色：只读销售负责人，便于权限中心直接展示自定义角色。
INSERT INTO roles (id, name, org_id, description, permissions, is_system)
VALUES (
    'custom_sales_lead',
    '销售负责人',
    '00000000-0000-0000-0000-000000000001',
    '负责标讯跟进、商机与汇报材料，不能管理成员和账单。',
    ARRAY['bid.follow', 'opportunity.write', 'approval.write', 'deck.write', 'copilot.use', 'employee.read'],
    false
)
ON CONFLICT (id) DO NOTHING;
