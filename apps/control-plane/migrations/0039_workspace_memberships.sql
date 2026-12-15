CREATE TABLE workspace_memberships (
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'member'
        CHECK (role IN ('owner', 'member')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX workspace_memberships_user_idx
    ON workspace_memberships (org_id, user_id, created_at DESC);

ALTER TABLE workspace_memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspace_memberships
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_memberships TO deos_app;
