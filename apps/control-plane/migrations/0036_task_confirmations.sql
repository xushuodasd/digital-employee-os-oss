CREATE TABLE task_confirmations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    task_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step_index integer NOT NULL CHECK (step_index >= 0),
    tool text NOT NULL CHECK (char_length(tool) BETWEEN 1 AND 128),
    action text NOT NULL DEFAULT '' CHECK (char_length(action) <= 512),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
    decided_by uuid,
    decision_note text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 1000),
    expires_at timestamptz NOT NULL,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (task_id, step_index)
);

CREATE INDEX task_confirmations_pending_idx
    ON task_confirmations (org_id, user_id, created_at DESC)
    WHERE status = 'pending';

ALTER TABLE task_confirmations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON task_confirmations
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON task_confirmations TO deos_app;
