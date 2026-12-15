CREATE TABLE workspaces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('personal', 'team')),
    owner_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    runtime_profile_id text NOT NULL CHECK (char_length(runtime_profile_id) BETWEEN 1 AND 64),
    desired_state text NOT NULL DEFAULT 'stopped'
        CHECK (desired_state IN ('running', 'stopped')),
    observed_state text NOT NULL DEFAULT 'stopped'
        CHECK (observed_state IN ('stopped', 'starting', 'ready', 'stopping', 'error')),
    node_id text NOT NULL DEFAULT '' CHECK (char_length(node_id) <= 128),
    workload_id text NOT NULL DEFAULT '' CHECK (char_length(workload_id) <= 128),
    volume_id text NOT NULL DEFAULT '' CHECK (char_length(volume_id) <= 128),
    generation bigint NOT NULL DEFAULT 0,
    observed_generation bigint NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '' CHECK (char_length(last_error) <= 1024),
    last_activity_at timestamptz,
    lease_owner text NOT NULL DEFAULT '' CHECK (char_length(lease_owner) <= 128),
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (
        (kind = 'personal' AND owner_user_id IS NOT NULL)
        OR (kind = 'team' AND owner_user_id IS NULL)
    )
);

CREATE UNIQUE INDEX workspaces_personal_owner_uidx
    ON workspaces (org_id, owner_user_id)
    WHERE kind = 'personal';

CREATE INDEX workspaces_reconcile_idx
    ON workspaces (desired_state, observed_state, generation, observed_generation, lease_until);

ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspaces
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON workspaces TO deos_app;
