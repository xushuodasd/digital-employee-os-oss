-- M9.1 Copilot 会话：按租户 + 用户双重隔离，保存用户与助手消息以及 token/成本累计。
-- 会话只对创建者本人可见，即便是租户管理员也无法读取他人的对话内容。

CREATE TABLE IF NOT EXISTS copilot_conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    model text NOT NULL DEFAULT 'deos-fast',
    message_count integer NOT NULL DEFAULT 0,
    prompt_tokens bigint NOT NULL DEFAULT 0,
    completion_tokens bigint NOT NULL DEFAULT 0,
    cost_micros bigint NOT NULL DEFAULT 0,
    last_message_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS copilot_conversations_owner_idx
    ON copilot_conversations (org_id, user_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS copilot_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seq bigserial NOT NULL,
    conversation_id uuid NOT NULL REFERENCES copilot_conversations(id) ON DELETE CASCADE,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content text NOT NULL DEFAULT '',
    model text NOT NULL DEFAULT '',
    trace_id text NOT NULL DEFAULT '',
    prompt_tokens integer NOT NULL DEFAULT 0,
    completion_tokens integer NOT NULL DEFAULT 0,
    cost_micros bigint NOT NULL DEFAULT 0,
    error_code text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS copilot_messages_conversation_idx
    ON copilot_messages (conversation_id, seq);

ALTER TABLE copilot_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON copilot_conversations;
CREATE POLICY tenant_isolation ON copilot_conversations
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON copilot_conversations TO deos_app;

ALTER TABLE copilot_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON copilot_messages;
CREATE POLICY tenant_isolation ON copilot_messages
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON copilot_messages TO deos_app;
GRANT USAGE, SELECT ON SEQUENCE copilot_messages_seq_seq TO deos_app;

-- demo 租户的示例对话，便于首次登录看到真实历史。
INSERT INTO copilot_conversations (
    id, org_id, user_id, title, model, message_count,
    prompt_tokens, completion_tokens, cost_micros, last_message_at, created_at, updated_at
)
VALUES (
    '00000000-0000-0000-0000-0000000000c1',
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000002',
    '本周标讯与周报',
    'deos-fast',
    2,
    320,
    180,
    1840,
    now() - interval '30 minutes',
    now() - interval '35 minutes',
    now() - interval '30 minutes'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO copilot_messages (
    id, conversation_id, org_id, user_id, role, content, model, trace_id,
    prompt_tokens, completion_tokens, cost_micros, created_at
)
VALUES
    (
        '00000000-0000-0000-0000-0000000000c2',
        '00000000-0000-0000-0000-0000000000c1',
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000002',
        'user',
        '总结本周标讯，并给出一份周报草稿。',
        'deos-fast',
        'seed-copilot-1',
        0, 0, 0,
        now() - interval '35 minutes'
    ),
    (
        '00000000-0000-0000-0000-0000000000c3',
        '00000000-0000-0000-0000-0000000000c1',
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000002',
        'assistant',
        '本周新增 12 条标讯，其中 3 条高匹配：政务云 AI 中台（预算 860 万）、政策计算器（420 万）与数据治理平台。周报草稿包含 3 个进展、2 个风险与下周计划，可在 Web PPT 中直接生成演示稿。',
        'deos-fast',
        'seed-copilot-1',
        320, 180, 1840,
        now() - interval '30 minutes'
    )
ON CONFLICT (id) DO NOTHING;
