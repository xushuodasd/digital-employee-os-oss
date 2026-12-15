-- M4.4 上游成本、毛利与对账。
-- upstream_cost_known=true 表示该笔调用有可信上游成本；未配置上游价格的模型不参与毛利率计算。

ALTER TABLE billing_ledger
    ADD COLUMN IF NOT EXISTS upstream text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS upstream_model text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS upstream_request_id text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS upstream_cost_micros bigint NOT NULL DEFAULT 0 CHECK (upstream_cost_micros >= 0),
    ADD COLUMN IF NOT EXISTS upstream_cost_known boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS billing_ledger_org_upstream_created_idx
    ON billing_ledger (org_id, upstream, created_at DESC);
