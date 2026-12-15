-- 七曜巡星对话：按 org + owner + personal workspace 三重隔离持久化会话、回合与消息。
-- 一个会话同时最多一个活跃回合（queued/running）；回合以 Idempotency-Key 幂等，
-- 工作节点通过租约栅栏认领并写入助手/工具消息。内容只保存在消息表中，不写入日志。

CREATE TABLE agent_conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 120),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX agent_conversations_recent_idx
    ON agent_conversations(org_id, workspace_id, owner_user_id, updated_at DESC, id DESC);

CREATE TABLE agent_conversation_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    conversation_id uuid NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
    idempotency_scope text NOT NULL CHECK (char_length(idempotency_scope) BETWEEN 1 AND 80),
    client_key text NOT NULL CHECK (char_length(client_key) BETWEEN 1 AND 128),
    request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
    error_message text NOT NULL DEFAULT '' CHECK (char_length(error_message) <= 2048),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_id uuid,
    lease_until timestamptz,
    available_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, idempotency_scope, client_key)
);

-- One active turn per conversation across every worker instance.
CREATE UNIQUE INDEX agent_conversation_runs_active_uidx
    ON agent_conversation_runs(conversation_id) WHERE status IN ('queued', 'running');

CREATE INDEX agent_conversation_runs_claim_idx
    ON agent_conversation_runs(available_at, created_at) WHERE status = 'queued';
CREATE INDEX agent_conversation_runs_lease_idx
    ON agent_conversation_runs(lease_until) WHERE status = 'running';
CREATE INDEX agent_conversation_runs_conversation_idx
    ON agent_conversation_runs(conversation_id, created_at DESC, id DESC);
CREATE INDEX agent_conversation_runs_workspace_idx
    ON agent_conversation_runs(org_id, workspace_id, created_at DESC);
CREATE INDEX agent_conversation_runs_active_workspace_idx
    ON agent_conversation_runs(org_id, workspace_id, owner_user_id)
    WHERE status IN ('queued', 'running');

CREATE TABLE agent_conversation_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seq bigserial NOT NULL,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    conversation_id uuid NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
    run_id uuid REFERENCES agent_conversation_runs(id) ON DELETE SET NULL,
    role text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content text NOT NULL DEFAULT '' CHECK (char_length(content) <= 32768),
    tool text NOT NULL DEFAULT '' CHECK (char_length(tool) <= 128),
    artifact_path text NOT NULL DEFAULT '' CHECK (char_length(artifact_path) <= 1024),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- seq is the insertion order used to return a stable transcript.
CREATE UNIQUE INDEX agent_conversation_messages_seq_uidx
    ON agent_conversation_messages(seq);
CREATE INDEX agent_conversation_messages_conversation_idx
    ON agent_conversation_messages(conversation_id, seq);

ALTER TABLE agent_conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_conversations
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON agent_conversations TO deos_app;

ALTER TABLE agent_conversation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_conversation_runs
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON agent_conversation_runs TO deos_app;

ALTER TABLE agent_conversation_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_conversation_messages
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON agent_conversation_messages TO deos_app;
GRANT USAGE, SELECT ON SEQUENCE agent_conversation_messages_seq_seq TO deos_app;
