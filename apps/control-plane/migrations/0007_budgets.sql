-- M4.3 预算与成本归因。
-- 预算按月统计已结算的 charge 流水；reserved 记录在途预扣，确保并发下也不超过预算上限。

ALTER TABLE billing_reservations
    ADD COLUMN IF NOT EXISTS app_id text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS agent_id text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS run_id text NOT NULL DEFAULT '';

ALTER TABLE billing_ledger
    ADD COLUMN IF NOT EXISTS app_id text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS agent_id text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS run_id text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS billing_ledger_org_model_created_idx
    ON billing_ledger (org_id, model, created_at DESC);
CREATE INDEX IF NOT EXISTS billing_ledger_org_app_created_idx
    ON billing_ledger (org_id, app_id, created_at DESC);

CREATE TABLE IF NOT EXISTS billing_budgets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    scope text NOT NULL CHECK (scope IN ('tenant', 'model', 'app')),
    scope_id text NOT NULL DEFAULT '',
    period text NOT NULL DEFAULT 'monthly' CHECK (period IN ('monthly')),
    currency text NOT NULL DEFAULT 'CNY',
    limit_micros bigint NOT NULL CHECK (limit_micros > 0),
    reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT billing_budgets_scope_id CHECK (
        (scope = 'tenant' AND scope_id = '') OR (scope <> 'tenant' AND scope_id <> '')
    ),
    UNIQUE (org_id, scope, scope_id, period)
);

CREATE TABLE IF NOT EXISTS billing_budget_holds (
    budget_id uuid NOT NULL REFERENCES billing_budgets(id) ON DELETE CASCADE,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    request_id text NOT NULL,
    amount_micros bigint NOT NULL CHECK (amount_micros >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (budget_id, request_id)
);
CREATE INDEX IF NOT EXISTS billing_budget_holds_request_idx
    ON billing_budget_holds (org_id, request_id);

ALTER TABLE billing_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_budget_holds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON billing_budgets;
CREATE POLICY tenant_isolation ON billing_budgets
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON billing_budget_holds;
CREATE POLICY tenant_isolation ON billing_budget_holds
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON billing_budgets, billing_budget_holds TO deos_app;

-- 演示租户默认月预算 ¥50，便于本地演示熔断与看板。
INSERT INTO billing_budgets (org_id, scope, scope_id, limit_micros)
SELECT id, 'tenant', '', 50000000 FROM orgs WHERE slug IN ('demo', 'other')
ON CONFLICT (org_id, scope, scope_id, period) DO NOTHING;
