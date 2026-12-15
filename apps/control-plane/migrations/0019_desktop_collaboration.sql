-- M9.4 桌面端协作接口：个人访问令牌（PAT）、桌面任务与事件回调。
-- 个人令牌只保存 SHA-256 哈希，原文仅在创建响应中返回一次；
-- 桌面任务按 org + user 双重隔离，复用员工运行执行器；
-- 回调使用每租户独立密钥做 HMAC 签名，并带时间戳防重放。

CREATE TABLE IF NOT EXISTS personal_access_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    token_prefix text NOT NULL,
    scopes text[] NOT NULL DEFAULT '{}',
    expires_at timestamptz,
    last_used_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS personal_access_tokens_org_user_idx
    ON personal_access_tokens (org_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS desktop_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    employee_id uuid REFERENCES digital_employees(id) ON DELETE SET NULL,
    title text NOT NULL DEFAULT '',
    input text NOT NULL,
    model text NOT NULL DEFAULT 'deos-fast',
    status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
    output text NOT NULL DEFAULT '',
    error_message text NOT NULL DEFAULT '',
    prompt_tokens integer NOT NULL DEFAULT 0,
    completion_tokens integer NOT NULL DEFAULT 0,
    cost_micros bigint NOT NULL DEFAULT 0,
    steps jsonb NOT NULL DEFAULT '[]'::jsonb,
    trace_id text NOT NULL DEFAULT '',
    source text NOT NULL DEFAULT 'desktop-api',
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS desktop_tasks_org_user_idx
    ON desktop_tasks (org_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS desktop_tasks_active_idx
    ON desktop_tasks (org_id, status, updated_at)
    WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS desktop_webhooks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url text NOT NULL,
    secret text NOT NULL,
    events text[] NOT NULL DEFAULT '{task.finished}',
    enabled boolean NOT NULL DEFAULT true,
    last_delivery_at timestamptz,
    last_status integer,
    last_error text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS desktop_webhooks_org_idx
    ON desktop_webhooks (org_id, created_at DESC);

ALTER TABLE personal_access_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON personal_access_tokens;
CREATE POLICY tenant_isolation ON personal_access_tokens
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON personal_access_tokens TO deos_app;

ALTER TABLE desktop_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON desktop_tasks;
CREATE POLICY tenant_isolation ON desktop_tasks
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON desktop_tasks TO deos_app;

ALTER TABLE desktop_webhooks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON desktop_webhooks;
CREATE POLICY tenant_isolation ON desktop_webhooks
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON desktop_webhooks TO deos_app;

-- 令牌解析必须发生在拿到 org_id 之前，无法走常规 RLS 租户事务。
-- 这里用 SECURITY DEFINER 函数按哈希精确查找，同时更新 last_used_at，
-- 并一次性返回用户角色；函数只返回有效令牌，撤销/过期令牌查不到。
CREATE OR REPLACE FUNCTION deos_resolve_pat(p_token_hash text)
RETURNS TABLE (
    token_id uuid,
    org_id uuid,
    user_id uuid,
    name text,
    scopes text[],
    roles text[],
    expires_at timestamptz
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
        RETURNING p.id, p.org_id, p.user_id, p.name, p.scopes, p.expires_at
    )
    SELECT t.id,
           t.org_id,
           t.user_id,
           t.name,
           t.scopes,
           COALESCE(array_agg(ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}'),
           t.expires_at
    FROM touched t
    LEFT JOIN user_roles ur ON ur.user_id = t.user_id AND ur.org_id = t.org_id
    GROUP BY t.id, t.org_id, t.user_id, t.name, t.scopes, t.expires_at;
END
$$;

GRANT EXECUTE ON FUNCTION deos_resolve_pat(text) TO deos_app;

-- 桌面协作应用进入应用目录，默认在演示租户安装，便于从启动台打开。
INSERT INTO apps (id, name, version, type, category, icon, entry, permissions)
VALUES (
    'desktop-hub',
    '桌面协作',
    '1.0.0',
    'native',
    'platform',
    '/icons/desktop-hub.svg',
    'apps/desktop-hub',
    ARRAY['desktop.read', 'desktop.write']
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog, released_at)
VALUES (
    'desktop-hub',
    '1.0.0',
    '首个版本：个人访问令牌、桌面任务提交与事件回调。',
    now()
)
ON CONFLICT (app_id, version) DO NOTHING;

INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
SELECT o.id, 'desktop-hub', '1.0.0', 'installed',
       ARRAY['desktop.read', 'desktop.write'], u.id, 'free'
FROM orgs o
JOIN LATERAL (
    SELECT id FROM users WHERE org_id = o.id ORDER BY created_at ASC, id ASC LIMIT 1
) u ON true
WHERE o.id = '00000000-0000-0000-0000-000000000001'
ON CONFLICT (org_id, app_id) DO NOTHING;
