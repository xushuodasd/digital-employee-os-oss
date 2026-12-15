-- WorkBuddy 设备接入协议：一次性配对码、设备令牌、能力上报、心跳、任务租约与流式事件。
-- 设备令牌与配对码只保存 SHA-256 哈希；配对发生在未登录状态，通过 SECURITY DEFINER
-- 函数按哈希原子消费配对码并创建租户内的设备记录。

CREATE TABLE IF NOT EXISTS workbuddy_pairing_codes (
    code_hash text PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workbuddy_pairing_codes_org_idx
    ON workbuddy_pairing_codes (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workbuddy_devices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL,
    platform text NOT NULL DEFAULT '',
    app_version text NOT NULL DEFAULT '',
    fingerprint text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
    token_hash text NOT NULL UNIQUE,
    token_prefix text NOT NULL,
    last_seen_at timestamptz,
    paired_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workbuddy_devices_org_idx
    ON workbuddy_devices (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workbuddy_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    device_id uuid NOT NULL REFERENCES workbuddy_devices(id) ON DELETE CASCADE,
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
    input jsonb NOT NULL DEFAULT '{}'::jsonb,
    result jsonb NOT NULL DEFAULT '{}'::jsonb,
    error_message text NOT NULL DEFAULT '',
    attempts integer NOT NULL DEFAULT 0,
    lease_until timestamptz,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workbuddy_tasks_device_idx
    ON workbuddy_tasks (org_id, device_id, status, created_at);

CREATE INDEX IF NOT EXISTS workbuddy_tasks_org_idx
    ON workbuddy_tasks (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workbuddy_task_events (
    id bigserial PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    task_id uuid NOT NULL REFERENCES workbuddy_tasks(id) ON DELETE CASCADE,
    device_id uuid NOT NULL REFERENCES workbuddy_devices(id) ON DELETE CASCADE,
    seq bigint NOT NULL CHECK (seq > 0),
    type text NOT NULL,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (task_id, seq)
);

CREATE INDEX IF NOT EXISTS workbuddy_task_events_task_idx
    ON workbuddy_task_events (task_id, seq);

ALTER TABLE workbuddy_pairing_codes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workbuddy_pairing_codes;
CREATE POLICY tenant_isolation ON workbuddy_pairing_codes
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workbuddy_pairing_codes TO deos_app;

ALTER TABLE workbuddy_devices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workbuddy_devices;
CREATE POLICY tenant_isolation ON workbuddy_devices
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workbuddy_devices TO deos_app;

ALTER TABLE workbuddy_tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workbuddy_tasks;
CREATE POLICY tenant_isolation ON workbuddy_tasks
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workbuddy_tasks TO deos_app;

ALTER TABLE workbuddy_task_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workbuddy_task_events;
CREATE POLICY tenant_isolation ON workbuddy_task_events
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workbuddy_task_events TO deos_app;
GRANT USAGE, SELECT ON SEQUENCE workbuddy_task_events_id_seq TO deos_app;

-- 配对发生在登录之前，无法携带租户上下文：按配对码哈希原子消费并创建设备。
CREATE OR REPLACE FUNCTION deos_consume_workbuddy_pairing_code(
    p_code_hash text,
    p_name text,
    p_platform text,
    p_app_version text,
    p_fingerprint text,
    p_capabilities jsonb,
    p_token_hash text,
    p_token_prefix text
)
RETURNS TABLE (device_id uuid, org_id uuid, user_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_code workbuddy_pairing_codes%ROWTYPE;
    v_device_id uuid;
BEGIN
    SELECT * INTO v_code
    FROM workbuddy_pairing_codes
    WHERE code_hash = p_code_hash
      AND used_at IS NULL
      AND expires_at > now()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    UPDATE workbuddy_pairing_codes
    SET used_at = now()
    WHERE code_hash = p_code_hash;

    INSERT INTO workbuddy_devices (
        org_id, user_id, name, platform, app_version, fingerprint,
        capabilities, token_hash, token_prefix, paired_at
    ) VALUES (
        v_code.org_id, v_code.user_id, p_name, p_platform, p_app_version, p_fingerprint,
        COALESCE(p_capabilities, '{}'::jsonb), p_token_hash, p_token_prefix, now()
    )
    RETURNING id INTO v_device_id;

    RETURN QUERY SELECT v_device_id, v_code.org_id, v_code.user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION deos_consume_workbuddy_pairing_code(
    text, text, text, text, text, jsonb, text, text
) TO deos_app;

-- 设备令牌解析同样发生在拿到 org_id 之前；只返回未撤销设备。
CREATE OR REPLACE FUNCTION deos_resolve_workbuddy_device(p_token_hash text)
RETURNS TABLE (device_id uuid, org_id uuid, user_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT id, org_id, user_id
    FROM workbuddy_devices
    WHERE token_hash = p_token_hash
      AND status = 'active'
$$;

GRANT EXECUTE ON FUNCTION deos_resolve_workbuddy_device(text) TO deos_app;
