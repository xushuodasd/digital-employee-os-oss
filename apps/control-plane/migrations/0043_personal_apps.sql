-- 七曜巡星个人应用：应用元数据与平台托管的 JSON 记录。
--
-- 应用以稳定 UUID 标识，归属 org + owner + 个人工作区。记录同时落
-- org_id、owner_user_id 与 app_id，并用复合外键保证记录边界必须与
-- 应用一致；跨应用、同组织不同账号与跨组织读取都由查询条件和 RLS
-- 双重约束。记录版本用于并发修改检查，容量边界由 store 在事务内
-- 串行校验（单条大小、条数与总字节数）。
--
-- 生成的应用代码不得直接持有 OS 会话；本阶段只提供经账号鉴权的
-- 宿主入口，隔离来源与短时应用会话留待后续阶段。

-- id 已是主键。这两条唯一索引只为新外键提供复合目标，不改变既有行的有效性。
CREATE UNIQUE INDEX users_personal_app_boundary_uidx ON users (org_id, id);
CREATE UNIQUE INDEX workspaces_personal_app_boundary_uidx
    ON workspaces (id, org_id, owner_user_id);

CREATE TABLE personal_apps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- 供记录复合外键引用，从数据库层固定 org + owner + app 三重边界。
    UNIQUE (id, org_id, owner_user_id),
    CONSTRAINT personal_apps_owner_fk
        FOREIGN KEY (org_id, owner_user_id)
        REFERENCES users (org_id, id) ON DELETE CASCADE,
    -- workspaces 的 kind CHECK 规定只有个人工作区有非空 owner_user_id。
    CONSTRAINT personal_apps_workspace_boundary_fk
        FOREIGN KEY (workspace_id, org_id, owner_user_id)
        REFERENCES workspaces (id, org_id, owner_user_id) ON DELETE CASCADE
);

CREATE INDEX personal_apps_owner_idx
    ON personal_apps (org_id, owner_user_id, updated_at DESC, id DESC);
CREATE INDEX personal_apps_workspace_idx
    ON personal_apps (org_id, workspace_id);

ALTER TABLE personal_apps ENABLE ROW LEVEL SECURITY;
CREATE POLICY personal_app_isolation ON personal_apps
    USING (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    );
GRANT SELECT, INSERT, UPDATE, DELETE ON personal_apps TO deos_app;

CREATE TABLE personal_app_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_id uuid NOT NULL,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) <> 'null'),
    size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 65536),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT personal_app_records_boundary_fk
        FOREIGN KEY (app_id, org_id, owner_user_id)
        REFERENCES personal_apps (id, org_id, owner_user_id)
        ON DELETE CASCADE
);

CREATE INDEX personal_app_records_app_idx
    ON personal_app_records (org_id, owner_user_id, app_id, created_at ASC, id ASC);
CREATE INDEX personal_app_records_boundary_idx
    ON personal_app_records (app_id, org_id, owner_user_id);

ALTER TABLE personal_app_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY personal_app_isolation ON personal_app_records
    USING (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    );
GRANT SELECT, INSERT, UPDATE, DELETE ON personal_app_records TO deos_app;
