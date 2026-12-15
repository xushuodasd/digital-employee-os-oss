-- Link a durable inbox notice to the exact cloud agent run that produced it.
-- Historical rows keep NULL forever, so old task notices and desktop-origin
-- notifications never acquire a run pointer.
ALTER TABLE user_notifications
    ADD COLUMN cloud_run_id uuid;

-- The foreign key is scoped by the owning tenant and account, not only by the
-- run id, so a notice can never reference another org's or another account's
-- run even when both ids exist. PostgreSQL 15+ supports clearing only the
-- referenced column on delete, which keeps the inbox row and read receipts.
CREATE UNIQUE INDEX cloud_agent_runs_owner_scope_uidx
    ON cloud_agent_runs (org_id, owner_user_id, id);

ALTER TABLE user_notifications
    ADD CONSTRAINT user_notifications_cloud_run_fk
    FOREIGN KEY (org_id, user_id, cloud_run_id)
    REFERENCES cloud_agent_runs (org_id, owner_user_id, id)
    ON DELETE SET NULL (cloud_run_id);

-- A terminal run commits at most one notice. Lease fencing already guarantees
-- a single terminal transition; this index makes the uniqueness explicit and
-- independent of that protocol.
CREATE UNIQUE INDEX user_notifications_cloud_run_uidx
    ON user_notifications (cloud_run_id)
    WHERE cloud_run_id IS NOT NULL;
