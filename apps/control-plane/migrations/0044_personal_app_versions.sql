-- 七曜巡星个人应用：不可变候选版本与发布指针。
-- 依赖 0043 的 personal_apps(id, org_id, owner_user_id)，不修改该表。
-- 注意：本文件必须在 0043 之后执行；仅检出本分支而没有 0043 时，migrate 会在 0042 之后失败。
-- 应用标识复用 personal_apps 的稳定 UUID；多个候选版本共存但内容不可更新。
-- 个人记录按 app_id 归属（见 0043），不引用版本，因此新增、切换或回退版本都不会删除记录。

CREATE TABLE personal_app_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    app_id uuid NOT NULL,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version_number integer NOT NULL CHECK (version_number > 0),
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (app_id, org_id, owner_user_id)
        REFERENCES personal_apps(id, org_id, owner_user_id) ON DELETE CASCADE,
    UNIQUE (app_id, version_number),
    -- 供发布指针做复合外键，保证版本归属与发布记录完全一致。
    UNIQUE (id, app_id, org_id, owner_user_id)
);

CREATE INDEX personal_app_versions_app_idx
    ON personal_app_versions (app_id, created_at DESC, id DESC);
CREATE INDEX personal_app_versions_owner_idx
    ON personal_app_versions (org_id, owner_user_id, created_at DESC);

-- 候选版本只允许插入；应用数据写到哪个版本由发布指针决定。
CREATE FUNCTION personal_app_versions_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'personal app versions are immutable';
    RETURN NULL;
END;
$$;

CREATE TRIGGER personal_app_versions_immutable
    BEFORE UPDATE ON personal_app_versions
    FOR EACH ROW EXECUTE FUNCTION personal_app_versions_immutable();

CREATE TABLE personal_app_releases (
    app_id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version_id uuid NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (app_id, org_id, owner_user_id)
        REFERENCES personal_apps(id, org_id, owner_user_id) ON DELETE CASCADE,
    FOREIGN KEY (version_id, app_id, org_id, owner_user_id)
        REFERENCES personal_app_versions (id, app_id, org_id, owner_user_id)
        ON DELETE CASCADE
);

ALTER TABLE personal_app_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON personal_app_versions
    USING (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    )
    WITH CHECK (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    );
GRANT SELECT, INSERT ON personal_app_versions TO deos_app;

ALTER TABLE personal_app_releases ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON personal_app_releases
    USING (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    )
    WITH CHECK (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    );
GRANT SELECT, INSERT, UPDATE ON personal_app_releases TO deos_app;
