CREATE TABLE workspace_web_apps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    port integer NOT NULL CHECK (port BETWEEN 1024 AND 65535),
    label text NOT NULL DEFAULT '' CHECK (char_length(label) <= 80),
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, port)
);

CREATE INDEX workspace_web_apps_workspace_idx
    ON workspace_web_apps (org_id, workspace_id, created_at DESC);

ALTER TABLE workspace_web_apps ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspace_web_apps
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_web_apps TO deos_app;
