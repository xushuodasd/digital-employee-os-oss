-- M4.2 计费账本：钱包、预扣、流水。
-- 金额单位统一为货币微单位（1 CNY = 1,000,000 micros），只存整数，避免浮点误差。

CREATE TABLE IF NOT EXISTS wallets (
    org_id uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
    currency text NOT NULL DEFAULT 'CNY',
    balance_micros bigint NOT NULL DEFAULT 0 CHECK (balance_micros >= 0),
    reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT wallets_reserved_within_balance CHECK (reserved_micros <= balance_micros)
);

CREATE TABLE IF NOT EXISTS billing_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    request_id text NOT NULL,
    model text NOT NULL,
    currency text NOT NULL DEFAULT 'CNY',
    reserved_micros bigint NOT NULL CHECK (reserved_micros >= 0),
    settled_micros bigint NOT NULL DEFAULT 0 CHECK (settled_micros >= 0),
    status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'settled', 'released')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, request_id)
);
CREATE INDEX IF NOT EXISTS billing_reservations_org_status_idx
    ON billing_reservations (org_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS billing_ledger (
    id bigserial PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    request_id text NOT NULL,
    entry_type text NOT NULL CHECK (entry_type IN ('recharge', 'reserve', 'release', 'charge')),
    amount_micros bigint NOT NULL,
    balance_after_micros bigint NOT NULL CHECK (balance_after_micros >= 0),
    reserved_after_micros bigint NOT NULL CHECK (reserved_after_micros >= 0),
    currency text NOT NULL DEFAULT 'CNY',
    model text NOT NULL DEFAULT '',
    prompt_tokens integer NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
    completion_tokens integer NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_ledger_org_created_idx
    ON billing_ledger (org_id, created_at DESC, id DESC);

ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON wallets;
CREATE POLICY tenant_isolation ON wallets
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON billing_reservations;
CREATE POLICY tenant_isolation ON billing_reservations
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON billing_ledger;
CREATE POLICY tenant_isolation ON billing_ledger
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON wallets, billing_reservations, billing_ledger TO deos_app;
GRANT USAGE, SELECT ON SEQUENCE billing_ledger_id_seq TO deos_app;

-- 演示租户预置 ¥100；正式租户由充值接口或运维入账。
INSERT INTO wallets (org_id, currency, balance_micros)
SELECT id, 'CNY', 100000000 FROM orgs WHERE slug IN ('demo', 'other')
ON CONFLICT (org_id) DO NOTHING;
