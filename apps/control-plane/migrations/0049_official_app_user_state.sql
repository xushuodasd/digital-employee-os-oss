-- A user's state survives uninstall. Access is checked against the current
-- installation in the same transaction as every state operation.
CREATE TABLE official_app_user_state (
    org_id uuid NOT NULL,
    owner_user_id uuid NOT NULL,
    app_id text NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision > 0),
    -- Preserve JSON strings and numbers without coercion to PostgreSQL types.
    data json NOT NULL CHECK (json_typeof(data) = 'object' AND octet_length(data::text) <= 262144),
    PRIMARY KEY (org_id, owner_user_id, app_id),
    FOREIGN KEY (org_id, owner_user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

ALTER TABLE official_app_user_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY official_app_state_isolation ON official_app_user_state
    USING (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_user_id = nullif(current_setting('app.personal_app_owner_id', true), '')::uuid
    );
GRANT SELECT, INSERT, UPDATE ON official_app_user_state TO deos_app;
