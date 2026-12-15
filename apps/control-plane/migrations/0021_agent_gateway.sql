-- M10.2 员工账单与 Agent Gateway：为桌面任务补充来源、外部 ID、幂等键与元数据，
-- 并记录签发令牌，用于按令牌统计每日任务量；个人令牌增加每日任务上限。
-- 沿用 desktop_tasks 表复用员工执行器，避免出现两套任务模型与两套审计。

ALTER TABLE desktop_tasks
    ADD COLUMN IF NOT EXISTS external_id text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS idempotency_key text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS pat_token_id uuid REFERENCES personal_access_tokens(id) ON DELETE SET NULL;

-- 同一 org + user 下幂等键唯一；空字符串不参与唯一约束，保持桌面端原有行为。
CREATE UNIQUE INDEX IF NOT EXISTS desktop_tasks_idempotency_idx
    ON desktop_tasks (org_id, user_id, idempotency_key)
    WHERE idempotency_key <> '';

CREATE INDEX IF NOT EXISTS desktop_tasks_pat_day_idx
    ON desktop_tasks (pat_token_id, created_at DESC)
    WHERE pat_token_id IS NOT NULL;

ALTER TABLE personal_access_tokens
    ADD COLUMN IF NOT EXISTS daily_task_limit integer NOT NULL DEFAULT 0;

ALTER TABLE personal_access_tokens
    DROP CONSTRAINT IF EXISTS personal_access_tokens_daily_task_limit_check;
ALTER TABLE personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_daily_task_limit_check
    CHECK (daily_task_limit >= 0);

-- 令牌解析在拿到 org_id 之前发生，必须用 SECURITY DEFINER 函数；
-- 新增 daily_task_limit，供 Agent Gateway 在提交任务时校验每令牌日限额。
-- Postgres 不允许直接修改函数返回类型，先删除再重建。
DROP FUNCTION IF EXISTS deos_resolve_pat(text);

CREATE FUNCTION deos_resolve_pat(p_token_hash text)
RETURNS TABLE (
    token_id uuid,
    org_id uuid,
    user_id uuid,
    name text,
    scopes text[],
    roles text[],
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
    )
    SELECT t.id,
           t.org_id,
           t.user_id,
           t.name,
           t.scopes,
           COALESCE(array_agg(ur.role_id) FILTER (WHERE ur.role_id IS NOT NULL), '{}'),
           t.expires_at,
           t.daily_task_limit
    FROM touched t
    LEFT JOIN user_roles ur ON ur.user_id = t.user_id AND ur.org_id = t.org_id
    GROUP BY t.id, t.org_id, t.user_id, t.name, t.scopes, t.expires_at, t.daily_task_limit;
END
$$;

GRANT EXECUTE ON FUNCTION deos_resolve_pat(text) TO deos_app;
