-- M3: Web PPT deck 持久化
-- deck 与 slides 按租户隔离；导出在浏览器端完成。

CREATE TABLE IF NOT EXISTS decks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    title text NOT NULL,
    theme text NOT NULL DEFAULT 'default'
        CHECK (theme IN ('default', 'dark', 'minimal')),
    slides jsonb NOT NULL DEFAULT '[]'::jsonb,
    version integer NOT NULL DEFAULT 1,
    created_by uuid NOT NULL REFERENCES users(id),
    updated_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS decks_org_updated_idx ON decks (org_id, updated_at DESC);

ALTER TABLE decks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON decks;
CREATE POLICY tenant_isolation ON decks
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON decks TO deos_app;

-- demo 租户的示例 deck
INSERT INTO decks (id, org_id, title, theme, slides, created_by, updated_by)
VALUES (
    '00000000-0000-0000-0000-0000000000d1',
    '00000000-0000-0000-0000-000000000001',
    '2026 Q4 标讯复盘',
    'default',
    '[
      {"id":"s1","title":"2026 Q4 标讯复盘","bullets":["销售增长 · 第 47 周","数据来源：中国政府采购网"],"layout":"cover"},
      {"id":"s2","title":"本周关键标讯","bullets":["新增 12 条标讯","3 条高匹配","浙江政务云项目预算 860 万"],"layout":"chart"},
      {"id":"s3","title":"商机跟进建议","bullets":["优先推进 3 个项目","本周完成方案初稿","同步审批中心走商机草稿流程"],"layout":"list"}
    ]'::jsonb,
    '00000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000002'
)
ON CONFLICT (id) DO NOTHING;
