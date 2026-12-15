CREATE TABLE user_notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN (
        'task.succeeded',
        'task.failed',
        'task.awaiting_confirmation',
        'task.cancelled'
    )),
    task_id uuid,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
    body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 2000),
    artifact_path text NOT NULL DEFAULT '' CHECK (char_length(artifact_path) <= 512),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX user_notifications_feed_idx
    ON user_notifications (org_id, user_id, created_at DESC, id DESC);

CREATE TABLE user_notification_reads (
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_id uuid NOT NULL REFERENCES user_notifications(id) ON DELETE CASCADE,
    read_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, user_id, notification_id)
);

ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_notifications
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE user_notification_reads ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_notification_reads
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON user_notifications TO deos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_notification_reads TO deos_app;
