-- M9.2 受控工具调用：记录模型申请执行的工具、风险等级与审批结果。
-- 低危只读工具自动执行；高危写操作必须由发起人确认（pending -> executed/rejected）。
-- 记录与所属会话一起按 org + user 双重隔离，租户管理员也无法读取他人记录。

CREATE TABLE IF NOT EXISTS copilot_tool_calls (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id uuid NOT NULL REFERENCES copilot_conversations(id) ON DELETE CASCADE,
    tool text NOT NULL,
    risk text NOT NULL CHECK (risk IN ('low', 'high')),
    status text NOT NULL CHECK (status IN ('pending', 'executed', 'rejected', 'failed')),
    arguments jsonb NOT NULL DEFAULT '{}'::jsonb,
    result jsonb,
    error_message text NOT NULL DEFAULT '',
    trace_id text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz
);

CREATE INDEX IF NOT EXISTS copilot_tool_calls_conversation_idx
    ON copilot_tool_calls (org_id, user_id, conversation_id, created_at);

ALTER TABLE copilot_tool_calls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON copilot_tool_calls;
CREATE POLICY tenant_isolation ON copilot_tool_calls
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON copilot_tool_calls TO deos_app;
