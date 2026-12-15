-- 审计日志与计费账本改为追加式：应用角色只能读取和写入，不能修改或删除已有记录。
-- 迁移与新表结构仍由所有者角色维护；如需更正，只能追加一条新的审计/账本记录。

REVOKE UPDATE, DELETE ON audit_log, billing_ledger FROM deos_app;
