-- M6.7 审计哈希链：为每个租户的审计日志建立 prev_hash / entry_hash。
-- 回填按 (org_id, id) 顺序进行，时间戳使用 Unix 微秒，与 Go 侧 domain.AuditHash 一致。
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS prev_hash text NOT NULL DEFAULT '';
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS entry_hash text NOT NULL DEFAULT '';

DO $$
DECLARE
    r record;
    previous text;
    current_org uuid;
BEGIN
    current_org := NULL;
    previous := '';
    FOR r IN SELECT * FROM audit_log ORDER BY org_id, id LOOP
        IF current_org IS DISTINCT FROM r.org_id THEN
            current_org := r.org_id;
            previous := '';
        END IF;
        UPDATE audit_log
        SET prev_hash = previous,
            entry_hash = encode(sha256(convert_to(
                previous || '|' ||
                ((EXTRACT(EPOCH FROM r.created_at) * 1000000)::bigint)::text || '|' ||
                r.org_id::text || '|' ||
                COALESCE(r.actor_id::text, '') || '|' ||
                r.action || '|' ||
                r.resource_type || '|' ||
                r.resource_id || '|' ||
                COALESCE(r.payload_hash, '') || '|' ||
                COALESCE(r.trace_id, '')
            , 'UTF8')), 'hex')
        WHERE id = r.id
        RETURNING entry_hash INTO previous;
    END LOOP;
END $$;
