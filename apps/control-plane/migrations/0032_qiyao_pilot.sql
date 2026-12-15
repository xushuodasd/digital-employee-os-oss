CREATE TABLE qiyao_pilots (
    org_id uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    tier text NOT NULL CHECK (tier IN ('trial', 'personal', 'team')),
    opened_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > opened_at)
);

CREATE TABLE qiyao_pilot_invites (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tier text NOT NULL CHECK (tier IN ('trial', 'personal', 'team')),
    digest bytea NOT NULL UNIQUE CHECK (octet_length(digest) = 32),
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    revoked_at timestamptz,
    redeemed_at timestamptz,
    CONSTRAINT qiyao_pilot_invite_terminal CHECK (revoked_at IS NULL OR redeemed_at IS NULL)
);
CREATE INDEX qiyao_pilot_invites_org_user_idx ON qiyao_pilot_invites (org_id, user_id, created_at DESC);

CREATE TABLE qiyao_pilot_seats (
    org_id uuid NOT NULL REFERENCES qiyao_pilots(org_id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (org_id, user_id)
);

CREATE TABLE qiyao_pilot_credit_requests (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES qiyao_pilots(org_id) ON DELETE CASCADE,
    -- Retain the applicant identifier in the review history after account removal.
    applicant_id uuid NOT NULL,
    idempotency_key text NOT NULL,
    requested_micros bigint NOT NULL CHECK (requested_micros > 0),
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    approved_micros bigint CHECK (approved_micros > 0 AND approved_micros <= requested_micros),
    decision_reason text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL,
    decided_at timestamptz,
    CONSTRAINT qiyao_pilot_credit_completion CHECK (
        (status = 'pending' AND decided_at IS NULL AND approved_micros IS NULL)
        OR (status = 'rejected' AND decided_at IS NOT NULL AND approved_micros IS NULL AND decision_reason <> '')
        OR (status = 'approved' AND decided_at IS NOT NULL AND approved_micros IS NOT NULL)
    ),
    UNIQUE (org_id, applicant_id, idempotency_key)
);
CREATE UNIQUE INDEX qiyao_pilot_one_pending_credit ON qiyao_pilot_credit_requests (org_id) WHERE status = 'pending';
CREATE INDEX qiyao_pilot_credit_requests_org_idx ON qiyao_pilot_credit_requests (org_id, created_at DESC);

DO $$
DECLARE
    pilot_table text;
BEGIN
    FOREACH pilot_table IN ARRAY ARRAY['qiyao_pilots', 'qiyao_pilot_invites', 'qiyao_pilot_seats', 'qiyao_pilot_credit_requests'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', pilot_table);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = nullif(current_setting(''app.org_id'', true), '''')::uuid) WITH CHECK (org_id = nullif(current_setting(''app.org_id'', true), '''')::uuid)', pilot_table);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO deos_app', pilot_table);
    END LOOP;
END $$;

ALTER TABLE billing_ledger DROP CONSTRAINT billing_ledger_entry_type_check;
ALTER TABLE billing_ledger ADD CONSTRAINT billing_ledger_entry_type_check
    CHECK (entry_type IN ('recharge', 'reserve', 'release', 'charge', 'refund', 'pilot_initial', 'pilot_extra'));
CREATE UNIQUE INDEX billing_ledger_pilot_grant_idx ON billing_ledger (org_id, entry_type, request_id)
    WHERE entry_type IN ('pilot_initial', 'pilot_extra');

ALTER TABLE desktop_tasks ADD COLUMN error_code text NOT NULL DEFAULT '';
CREATE INDEX desktop_tasks_pilot_insufficient_idx ON desktop_tasks (org_id, finished_at DESC)
    WHERE source = 'qiyao' AND error_code = 'insufficient_balance';
