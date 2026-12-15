-- Older databases can have recorded 0042 before it included this index and
-- grant change. Reconcile those databases without replaying 0042.
CREATE INDEX IF NOT EXISTS agent_conversation_runs_active_workspace_idx
    ON agent_conversation_runs(org_id, workspace_id, owner_user_id)
    WHERE status IN ('queued', 'running');

REVOKE UPDATE ON agent_conversation_runs FROM deos_app;
