-- 0068 的消费函数在“累加后会超限”时拒绝累加，导致 tokens_used 卡在限额以下，
-- 代理的预检查永远无法判定配额耗尽（示例：限额 100、已用 99、本次 2）。
-- 该版本改为始终累加（先做既有的懒窗口重置），累加后再判断是否超限；
-- 行保持更新，代理下一次请求即返回 429。
CREATE OR REPLACE FUNCTION deos_consume_workspace_ai_key(p_key_id uuid, p_tokens bigint)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_key workspace_ai_keys%ROWTYPE;
BEGIN
    IF p_tokens < 0 THEN
        RETURN 'invalid';
    END IF;

    SELECT * INTO v_key
    FROM workspace_ai_keys
    WHERE id = p_key_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'not_found';
    END IF;

    -- 配额窗口到期时先归零并推进窗口，保证一次消费只跨一个窗口。
    IF v_key.quota_reset_at IS NOT NULL AND v_key.quota_reset_at <= now() THEN
        v_key.tokens_used := 0;
        v_key.quota_reset_at := v_key.quota_reset_at + interval '1 month';
        WHILE v_key.quota_reset_at <= now() LOOP
            v_key.quota_reset_at := v_key.quota_reset_at + interval '1 month';
        END LOOP;
    END IF;

    -- 无论是否超限都累加；monthly_token_limit = 0 表示不限。
    v_key.tokens_used := v_key.tokens_used + p_tokens;
    UPDATE workspace_ai_keys
    SET tokens_used = v_key.tokens_used,
        quota_reset_at = v_key.quota_reset_at,
        last_used_at = now()
    WHERE id = p_key_id;

    IF v_key.monthly_token_limit > 0 AND v_key.tokens_used > v_key.monthly_token_limit THEN
        RETURN 'quota_exceeded';
    END IF;

    RETURN 'ok';
END;
$$;

GRANT EXECUTE ON FUNCTION deos_consume_workspace_ai_key(uuid, bigint) TO deos_app;

-- 安全卫生：SECURITY DEFINER 函数不应对 PUBLIC 开放执行权限。
REVOKE ALL ON FUNCTION deos_consume_workspace_ai_key(uuid, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION deos_resolve_workspace_ai_key(text) FROM PUBLIC;
