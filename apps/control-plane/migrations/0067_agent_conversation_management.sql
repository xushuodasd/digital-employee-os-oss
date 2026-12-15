ALTER TABLE agent_conversations
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN directory text NOT NULL DEFAULT ''
        CHECK (char_length(directory) <= 1024),
    ADD COLUMN kind text NOT NULL DEFAULT 'conversation'
        CHECK (kind IN ('conversation', 'personal_app_build'));

UPDATE agent_conversations c
SET kind = 'personal_app_build'
WHERE EXISTS (
    SELECT 1 FROM agent_conversation_runs r
    WHERE r.conversation_id = c.id AND r.purpose = 'personal_app_build'
);

GRANT DELETE ON agent_conversations, agent_conversation_runs, agent_conversation_messages TO deos_app;
