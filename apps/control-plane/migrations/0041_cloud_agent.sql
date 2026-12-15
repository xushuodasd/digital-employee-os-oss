CREATE TABLE cloud_agent_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skill text NOT NULL CHECK (skill IN ('daily-brief', 'csv-summary')),
    enabled boolean NOT NULL,
    run_time text NOT NULL CHECK (run_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 80),
    spec jsonb NOT NULL,
    next_run_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (enabled = (next_run_at IS NOT NULL)),
    UNIQUE (workspace_id, skill)
);

CREATE INDEX cloud_agent_plans_due_idx ON cloud_agent_plans(next_run_at) WHERE enabled;

CREATE TABLE cloud_agent_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skill text NOT NULL CHECK (skill IN ('daily-brief', 'csv-summary')),
    trigger text NOT NULL CHECK (trigger IN ('manual', 'schedule')),
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled', 'needs_review')),
    spec jsonb NOT NULL,
    checkpoint jsonb,
    result jsonb,
    error_message text NOT NULL DEFAULT '' CHECK (char_length(error_message) <= 2048),
    delivery_status text NOT NULL DEFAULT ''
        CHECK (delivery_status IN ('', 'sending', 'sent', 'failed', 'unknown')),
    client_key text CHECK (char_length(client_key) BETWEEN 1 AND 128),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_id uuid,
    lease_until timestamptz,
    scheduled_at timestamptz,
    available_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((trigger = 'schedule') = (scheduled_at IS NOT NULL)),
    UNIQUE (workspace_id, skill, scheduled_at),
    UNIQUE (workspace_id, skill, client_key)
);

-- One active attempt per workspace across every worker/scheduler instance.
CREATE UNIQUE INDEX cloud_agent_runs_active_uidx
    ON cloud_agent_runs(workspace_id) WHERE status = 'running';

CREATE INDEX cloud_agent_runs_history_idx
    ON cloud_agent_runs(org_id, workspace_id, created_at DESC, id DESC);
CREATE INDEX cloud_agent_runs_available_idx
    ON cloud_agent_runs(available_at, created_at) WHERE status = 'queued';
CREATE INDEX cloud_agent_runs_lease_idx
    ON cloud_agent_runs(lease_until) WHERE status = 'running';

CREATE TABLE cloud_agent_effects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    run_id uuid NOT NULL REFERENCES cloud_agent_runs(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    effect_id text NOT NULL CHECK (char_length(effect_id) BETWEEN 1 AND 128),
    idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 256),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'unknown')),
    lease_id uuid,
    detail text NOT NULL DEFAULT '' CHECK (char_length(detail) <= 1024),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, effect_id)
);

CREATE INDEX cloud_agent_effects_run_idx ON cloud_agent_effects(run_id, created_at);

ALTER TABLE cloud_agent_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cloud_agent_plans
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON cloud_agent_plans TO deos_app;

ALTER TABLE cloud_agent_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cloud_agent_runs
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON cloud_agent_runs TO deos_app;

ALTER TABLE cloud_agent_effects ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cloud_agent_effects
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON cloud_agent_effects TO deos_app;
