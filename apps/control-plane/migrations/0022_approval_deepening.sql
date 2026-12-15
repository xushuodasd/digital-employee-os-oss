-- M10.3 审批深化：模板、评论、提交时间与催办、演示成员。
-- 审批主流程仍为或签/会签并行模型；本轮补齐模板、加签/转交、评论、超时提醒、批量与统计。

ALTER TABLE approval_requests
    ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_reminded_at timestamptz;

-- 历史审批从未记录提交时间：用首次提交事件回填，找不到事件时退回更新时间。
UPDATE approval_requests r
SET submitted_at = COALESCE(
    (
        SELECT min(e.created_at)
        FROM approval_events e
        WHERE e.request_id = r.id AND e.action = 'approval.submit'
    ),
    r.updated_at
)
WHERE r.submitted_at IS NULL AND r.status <> 'draft';

CREATE INDEX IF NOT EXISTS approval_requests_pending_idx
    ON approval_requests (org_id, submitted_at)
    WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS approval_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'general',
    title text NOT NULL DEFAULT '',
    summary text NOT NULL DEFAULT '',
    mode text NOT NULL DEFAULT 'any' CHECK (mode IN ('any', 'all')),
    approvers jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS approval_templates_org_name_idx
    ON approval_templates (org_id, lower(name));

CREATE TABLE IF NOT EXISTS approval_comments (
    id bigserial PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    request_id uuid NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES users(id),
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS approval_comments_request_idx
    ON approval_comments (request_id, id);

ALTER TABLE approval_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON approval_templates;
CREATE POLICY tenant_isolation ON approval_templates
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation ON approval_comments;
CREATE POLICY tenant_isolation ON approval_comments
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON approval_templates, approval_comments TO deos_app;
GRANT USAGE, SELECT ON SEQUENCE approval_comments_id_seq TO deos_app;

-- 演示租户增加一名业务成员，便于演示加签、转交与高风险双人复核。
INSERT INTO users (id, org_id, email, password_hash, display_name)
VALUES (
    '00000000-0000-0000-0000-000000000004',
    '00000000-0000-0000-0000-000000000001',
    'member@deos.local',
    '$2a$10$QtGqbOtO4GWzozLV1MHa4e/e1FHsbr6mvPXHyIqiOH/F.3BJQBQ3.',
    'Demo Member'
)
ON CONFLICT DO NOTHING;

INSERT INTO user_roles (user_id, role_id, org_id)
VALUES (
    '00000000-0000-0000-0000-000000000004',
    'viewer',
    '00000000-0000-0000-0000-000000000001'
)
ON CONFLICT DO NOTHING;

-- 演示模板：新成员可直接套用，避免首次进入空白表单。
INSERT INTO approval_templates (id, org_id, name, kind, title, summary, mode, approvers, created_by)
SELECT
    '00000000-0000-0000-0000-0000000000a1',
    '00000000-0000-0000-0000-000000000001',
    '常规用印',
    'general',
    '用印申请：',
    '说明用印材料、份数与用途，附上相关审批依据。',
    'any',
    '["00000000-0000-0000-0000-000000000003"]'::jsonb,
    '00000000-0000-0000-0000-000000000002'
WHERE NOT EXISTS (
    SELECT 1 FROM approval_templates
    WHERE org_id = '00000000-0000-0000-0000-000000000001'
      AND lower(name) = lower('常规用印')
);
