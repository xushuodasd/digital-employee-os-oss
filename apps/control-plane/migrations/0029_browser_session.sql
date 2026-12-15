-- 浏览器会话：AI 与真人共享同一台本机浏览器。
-- 会话挂在 WorkBuddy 设备下，由设备上报 CDP 端点与页面状态，租户侧据此内嵌视图与接管。
-- 任务步骤仍复用 workbuddy_tasks / workbuddy_task_events，会话只保存共享状态。

CREATE TABLE IF NOT EXISTS browser_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    device_id uuid NOT NULL REFERENCES workbuddy_devices(id) ON DELETE CASCADE,
    task_id uuid REFERENCES workbuddy_tasks(id) ON DELETE SET NULL,
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'creating'
        CHECK (status IN ('creating', 'active', 'paused', 'taken_over', 'closed')),
    cdp_endpoint text NOT NULL DEFAULT '',
    ws_url text NOT NULL DEFAULT '',
    current_url text NOT NULL DEFAULT '',
    title text NOT NULL DEFAULT '',
    viewport jsonb NOT NULL DEFAULT '{}'::jsonb,
    takeover_by uuid REFERENCES users(id) ON DELETE SET NULL,
    takeover_at timestamptz,
    closed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS browser_sessions_device_idx
    ON browser_sessions (org_id, device_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS browser_sessions_org_idx
    ON browser_sessions (org_id, created_at DESC);

ALTER TABLE browser_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON browser_sessions;
CREATE POLICY tenant_isolation ON browser_sessions
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON browser_sessions TO deos_app;
