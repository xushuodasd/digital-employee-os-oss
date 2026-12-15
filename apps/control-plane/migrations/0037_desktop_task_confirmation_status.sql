-- Allow desktop tasks to pause for human confirmation, and add a lease for
-- reclaiming interrupted queued/running work without blind side-effect retries.

ALTER TABLE desktop_tasks DROP CONSTRAINT IF EXISTS desktop_tasks_status_check;
ALTER TABLE desktop_tasks
    ADD CONSTRAINT desktop_tasks_status_check
    CHECK (status IN (
        'queued',
        'running',
        'awaiting_confirmation',
        'succeeded',
        'failed',
        'cancelled'
    ));

ALTER TABLE desktop_tasks
    ADD COLUMN IF NOT EXISTS lease_id uuid,
    ADD COLUMN IF NOT EXISTS lease_until timestamptz,
    ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0
        CHECK (attempt_count >= 0);

CREATE INDEX IF NOT EXISTS desktop_tasks_lease_idx
    ON desktop_tasks (lease_until)
    WHERE status IN ('queued', 'running') AND lease_until IS NOT NULL;

DROP INDEX IF EXISTS desktop_tasks_active_idx;
CREATE INDEX desktop_tasks_active_idx
    ON desktop_tasks (org_id, status, updated_at)
    WHERE status IN ('queued', 'running', 'awaiting_confirmation');
