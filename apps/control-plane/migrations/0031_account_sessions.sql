CREATE TABLE auth_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client text NOT NULL CHECK (client IN ('browser', 'qiyao-desktop')),
    label text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);

CREATE INDEX auth_sessions_user_idx ON auth_sessions (org_id, user_id, last_seen_at DESC);

CREATE TABLE auth_session_tokens (
    hash bytea PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    used_at timestamptz
);

CREATE INDEX auth_session_tokens_session_idx ON auth_session_tokens (session_id);

CREATE TABLE auth_desktop_codes (
    hash bytea PRIMARY KEY,
    browser_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    redirect_uri text NOT NULL,
    challenge text NOT NULL,
    label text NOT NULL,
    expires_at timestamptz NOT NULL
);

GRANT SELECT, INSERT, UPDATE, DELETE ON auth_sessions, auth_session_tokens, auth_desktop_codes TO deos_app;

CREATE FUNCTION auth_session_account_active(p_org uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM users WHERE id = p_user AND org_id = p_org AND status = 'active'
    );
$$;
REVOKE ALL ON FUNCTION auth_session_account_active(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_session_account_active(uuid, uuid) TO deos_app;

CREATE FUNCTION auth_session_lock_active_account(p_org uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM users WHERE id = p_user AND org_id = p_org AND status = 'active'
        FOR SHARE
    );
$$;
REVOKE ALL ON FUNCTION auth_session_lock_active_account(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_session_lock_active_account(uuid, uuid) TO deos_app;

CREATE FUNCTION revoke_account_sessions_on_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.status <> 'active' OR NEW.password_hash <> OLD.password_hash THEN
        UPDATE auth_sessions
            SET revoked_at = now()
            WHERE org_id = NEW.org_id AND user_id = NEW.id AND revoked_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER users_revoke_account_sessions
    AFTER UPDATE OF status, password_hash ON users
    FOR EACH ROW EXECUTE FUNCTION revoke_account_sessions_on_change();
