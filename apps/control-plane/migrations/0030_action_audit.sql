-- 动作级审计：为浏览器会话、设备动作与审计查询补索引。
-- 审计列表新增按 action / resource_type / actor_id 与时间区间过滤，
-- 复合索引避免大租户下全表扫描；ip 列仅作追溯，不参与哈希链。

CREATE INDEX IF NOT EXISTS audit_log_org_action_time_idx
    ON audit_log (org_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_log_org_actor_time_idx
    ON audit_log (org_id, actor_id, created_at DESC);
