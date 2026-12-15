-- 停用账号的个人访问令牌必须立即失效。
-- 解析令牌时在最终用户行上要求 status = 'active'，避免已停用账号继续使用
-- 长期令牌访问桌面/Agent 接口；账号状态或密码变化时同步撤销未撤销的 PAT。

CREATE OR REPLACE FUNCTION deos_resolve_pat(p_token_hash text)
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
    JOIN users u ON u.id = t.user_id AND u.org_id = t.org_id AND u.status = 'active'
    LEFT JOIN aggregated a ON a.token_id = t.id;
END
$$;

GRANT EXECUTE ON FUNCTION deos_resolve_pat(text) TO deos_app;

CREATE OR REPLACE FUNCTION revoke_account_sessions_on_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.status <> 'active' OR NEW.password_hash <> OLD.password_hash THEN
        UPDATE auth_sessions
            SET revoked_at = now()
            WHERE org_id = NEW.org_id AND user_id = NEW.id AND revoked_at IS NULL;
        UPDATE personal_access_tokens
            SET revoked_at = now()
            WHERE org_id = NEW.org_id AND user_id = NEW.id AND revoked_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;
