-- 令牌消费发生在拿到 org_id 之前（调用方只有 key_id），在 deos_app 的租户 RLS
-- 下直接 UPDATE 会匹配零行。用 SECURITY DEFINER 函数完成配额重置、用量累加与
-- last_used_at 更新，由调用方按返回状态映射 nil / ErrQuotaExceeded / ErrNotFound。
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

    -- monthly_token_limit = 0 表示不限。
    IF v_key.monthly_token_limit > 0
       AND v_key.tokens_used > v_key.monthly_token_limit - p_tokens THEN
        UPDATE workspace_ai_keys
        SET tokens_used = v_key.tokens_used,
            quota_reset_at = v_key.quota_reset_at,
            last_used_at = now()
        WHERE id = p_key_id;
        RETURN 'quota_exceeded';
    END IF;

    UPDATE workspace_ai_keys
    SET tokens_used = v_key.tokens_used + p_tokens,
        quota_reset_at = v_key.quota_reset_at,
        last_used_at = now()
    WHERE id = p_key_id;

    RETURN 'ok';
END;
$$;

GRANT EXECUTE ON FUNCTION deos_consume_workspace_ai_key(uuid, bigint) TO deos_app;
