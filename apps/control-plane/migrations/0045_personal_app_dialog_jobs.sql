-- 七曜巡星个人应用构建任务：复用对话运行表与租约队列，给每条运行绑定不可变
-- 的意图（purpose）。普通对话固定为 conversation；个人应用构建固定为
-- personal_app_build，并绑定平台生成的应用 ID、工作区内项目目录和期望版本。
-- 两类运行使用各自独立的作用域幂等（personal_app:*），普通对话的
-- create/append 幂等键不受影响。
--
-- 应用与版本记录由后续迁移维护；这里只持久化运行所需的绑定，不建立跨模块
-- 外键，避免运行队列依赖应用存储的建表顺序。应用绑定由对话运行历史校验。

ALTER TABLE agent_conversation_runs
    ADD COLUMN purpose text NOT NULL DEFAULT 'conversation'
        CHECK (purpose IN ('conversation', 'personal_app_build')),
    ADD COLUMN app_id uuid,
    ADD COLUMN project_id text
        CHECK (project_id IS NULL OR char_length(project_id) BETWEEN 1 AND 200),
    ADD COLUMN expected_app_version integer
        CHECK (expected_app_version IS NULL OR expected_app_version >= 0);

-- 普通对话不得携带应用绑定；个人应用构建必须同时具备三项绑定。
ALTER TABLE agent_conversation_runs
    ADD CONSTRAINT agent_conversation_runs_purpose_binding CHECK (
        (purpose = 'conversation'
            AND app_id IS NULL AND project_id IS NULL AND expected_app_version IS NULL)
        OR (purpose = 'personal_app_build'
            AND app_id IS NOT NULL AND project_id IS NOT NULL AND expected_app_version IS NOT NULL)
    );

-- 个人应用 worker 的认领查询按 purpose 过滤；分开的索引避免它扫描普通对话队列。
CREATE INDEX agent_conversation_runs_personal_app_claim_idx
    ON agent_conversation_runs(available_at, created_at)
    WHERE status = 'queued' AND purpose = 'personal_app_build';

CREATE INDEX agent_conversation_runs_personal_app_lease_idx
    ON agent_conversation_runs(lease_until)
    WHERE status = 'running' AND purpose = 'personal_app_build';

-- 更新模式校验 app 已绑定到同一组织、工作区和所有者，并按项目目录复核。
CREATE INDEX agent_conversation_runs_personal_app_binding_idx
    ON agent_conversation_runs(org_id, workspace_id, owner_user_id, app_id, created_at)
    WHERE purpose = 'personal_app_build';

-- 追加构建时校验会话已绑定到同一 app/project。
CREATE INDEX agent_conversation_runs_personal_app_conversation_idx
    ON agent_conversation_runs(conversation_id, created_at)
    WHERE purpose = 'personal_app_build';
