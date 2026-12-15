ALTER TABLE workspaces
    ADD COLUMN idle_timeout_seconds integer CHECK (idle_timeout_seconds > 0),
    ADD COLUMN runtime_network_mode text NOT NULL DEFAULT 'deployment'
        CHECK (runtime_network_mode IN ('deployment', 'private', 'disabled')),
    ADD COLUMN runtime_policy_revision bigint NOT NULL DEFAULT 0 CHECK (runtime_policy_revision >= 0),
    ADD COLUMN idle_stop_generation bigint,
    ADD COLUMN idle_stop_retry_at timestamptz;

CREATE UNIQUE INDEX workspaces_org_id_uidx ON workspaces (org_id, id);

CREATE INDEX workspaces_idle_policy_idx ON workspaces (org_id, id)
    WHERE idle_timeout_seconds IS NOT NULL OR idle_stop_generation IS NOT NULL;

CREATE TABLE workspace_activity_leases (
    org_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    workload_id text NOT NULL CHECK (char_length(workload_id) BETWEEN 1 AND 128),
    generation bigint NOT NULL CHECK (generation >= 0),
    kind text NOT NULL CHECK (kind IN ('terminal', 'web', 'task')),
    activity_id text NOT NULL CHECK (char_length(activity_id) BETWEEN 1 AND 128),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (org_id, workspace_id, workload_id, generation, kind, activity_id),
    FOREIGN KEY (org_id, workspace_id) REFERENCES workspaces (org_id, id) ON DELETE CASCADE
);

CREATE INDEX workspace_activity_leases_expiry_idx
    ON workspace_activity_leases (org_id, workspace_id, workload_id, generation, expires_at);

ALTER TABLE workspace_activity_leases ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspace_activity_leases
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_activity_leases TO deos_app;
