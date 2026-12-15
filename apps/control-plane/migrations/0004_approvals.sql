-- M3: 审批中心持久化
-- 审批单、审批人步骤、事件流均按租户隔离。

CREATE TABLE IF NOT EXISTS approval_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind text NOT NULL DEFAULT 'general',
    title text NOT NULL,
    summary text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'cancelled')),
    mode text NOT NULL DEFAULT 'any' CHECK (mode IN ('any', 'all')),
    requester_id uuid NOT NULL REFERENCES users(id),
    source_type text NOT NULL DEFAULT '',
    source_id text NOT NULL DEFAULT '',
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS approval_requests_org_status_idx
    ON approval_requests (org_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS approval_requests_source_idx
    ON approval_requests (org_id, source_type, source_id);

CREATE TABLE IF NOT EXISTS approval_steps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    request_id uuid NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
    approver_id uuid NOT NULL REFERENCES users(id),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'skipped')),
    comment text NOT NULL DEFAULT '',
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS approval_steps_request_idx ON approval_steps (request_id);
CREATE INDEX IF NOT EXISTS approval_steps_approver_idx ON approval_steps (org_id, approver_id, status);

CREATE TABLE IF NOT EXISTS approval_events (
    id bigserial PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    request_id uuid NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES users(id),
    action text NOT NULL,
    comment text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS approval_events_request_idx ON approval_events (request_id, id);

ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON approval_requests;
CREATE POLICY tenant_isolation ON approval_requests
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON approval_steps;
CREATE POLICY tenant_isolation ON approval_steps
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON approval_events;
CREATE POLICY tenant_isolation ON approval_events
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE
    ON approval_requests, approval_steps, approval_events
    TO deos_app;
GRANT USAGE, SELECT ON SEQUENCE approval_events_id_seq TO deos_app;
