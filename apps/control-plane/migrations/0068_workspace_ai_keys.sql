CREATE TABLE IF NOT EXISTS workspace_ai_keys (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name text NOT NULL,
    prefix text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    secret_ciphertext text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    allowed_models jsonb NOT NULL DEFAULT '[]'::jsonb,
    monthly_token_limit bigint NOT NULL DEFAULT 0,
    tokens_used bigint NOT NULL DEFAULT 0,
    quota_reset_at timestamptz,
    expires_at timestamptz,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    rotated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS workspace_ai_keys_workspace_name_idx
    ON workspace_ai_keys (org_id, workspace_id, name) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS workspace_ai_keys_workspace_idx
    ON workspace_ai_keys (org_id, workspace_id, created_at DESC);

ALTER TABLE workspace_ai_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workspace_ai_keys;
CREATE POLICY tenant_isolation ON workspace_ai_keys
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_ai_keys TO deos_app;

CREATE OR REPLACE FUNCTION deos_resolve_workspace_ai_key(p_token_hash text)
RETURNS TABLE (
    id uuid, org_id uuid, user_id uuid, workspace_id uuid, name text, prefix text,
    status text, allowed_models jsonb, monthly_token_limit bigint, tokens_used bigint,
    quota_reset_at timestamptz, expires_at timestamptz, last_used_at timestamptz,
    created_at timestamptz, rotated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RETURN QUERY
    WITH touched AS (
        UPDATE workspace_ai_keys k
        SET last_used_at = now()
        WHERE k.token_hash = p_token_hash
        RETURNING k.*
    )
    SELECT t.id, t.org_id, t.user_id, t.workspace_id, t.name, t.prefix, t.status,
           t.allowed_models, t.monthly_token_limit, t.tokens_used, t.quota_reset_at,
           t.expires_at, t.last_used_at, t.created_at, t.rotated_at
    FROM touched t;
END;
$$;
GRANT EXECUTE ON FUNCTION deos_resolve_workspace_ai_key(text) TO deos_app;
