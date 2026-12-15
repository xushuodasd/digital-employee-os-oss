CREATE TABLE daily_brief_plans (
    org_id uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    topic text NOT NULL CHECK (char_length(topic) BETWEEN 1 AND 120),
    run_time text NOT NULL CHECK (run_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 80),
    enabled boolean NOT NULL,
    recipient text NOT NULL DEFAULT '' CHECK (char_length(recipient) <= 254),
    next_run_at timestamptz,
    CHECK (enabled = (next_run_at IS NOT NULL))
);

CREATE INDEX daily_brief_plans_due_idx ON daily_brief_plans(next_run_at) WHERE enabled;

CREATE TABLE daily_brief_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    topic text NOT NULL,
    recipient text NOT NULL DEFAULT '',
    trigger text NOT NULL CHECK (trigger IN ('manual', 'schedule')),
    scheduled_at timestamptz,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    stage text NOT NULL DEFAULT 'queued'
        CHECK (stage IN ('queued', 'fetching', 'composing', 'delivering', 'done', 'failed')),
    title text NOT NULL DEFAULT '',
    markdown text NOT NULL DEFAULT '',
    error_message text NOT NULL DEFAULT '',
    delivery_status text NOT NULL DEFAULT '' CHECK (delivery_status IN ('', 'sending', 'sent', 'failed', 'unknown')),
    client_key text CHECK (char_length(client_key) BETWEEN 1 AND 128),
    attempts integer NOT NULL DEFAULT 0,
    lease_id uuid,
    lease_until timestamptz,
    available_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    CHECK ((trigger = 'schedule') = (scheduled_at IS NOT NULL)),
    UNIQUE (org_id, scheduled_at),
    UNIQUE (org_id, client_key)
);

CREATE INDEX daily_brief_runs_history_idx ON daily_brief_runs(org_id, created_at DESC, id DESC);
CREATE INDEX daily_brief_runs_available_idx ON daily_brief_runs(available_at, created_at) WHERE status = 'queued';
CREATE INDEX daily_brief_runs_lease_idx ON daily_brief_runs(lease_until) WHERE status = 'running';

ALTER TABLE daily_brief_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON daily_brief_plans
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON daily_brief_plans TO deos_app;

ALTER TABLE daily_brief_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON daily_brief_runs
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT ON daily_brief_runs TO deos_app;
