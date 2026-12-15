-- M6.12 租户高风险审批策略：按审批类型覆盖内置默认值。
-- 未配置的类型回退到内置 contract/payment/data_export（高风险，至少 2 名非申请人审批人）。

CREATE TABLE IF NOT EXISTS approval_policies (
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind text NOT NULL,
    high_risk boolean NOT NULL DEFAULT true,
    min_approvers integer NOT NULL DEFAULT 2,
    updated_by uuid NOT NULL REFERENCES users(id),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, kind),
    CONSTRAINT approval_policies_min_approvers CHECK (
        (high_risk AND min_approvers BETWEEN 2 AND 10) OR
        (NOT high_risk AND min_approvers = 0)
    )
);

ALTER TABLE approval_policies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON approval_policies;
CREATE POLICY tenant_isolation ON approval_policies
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON approval_policies TO deos_app;
