CREATE TABLE collaboration_rooms (
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    owner_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (org_id, id),
    FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE collaboration_room_members (
    org_id uuid NOT NULL,
    room_id uuid NOT NULL,
    user_id uuid NOT NULL,
    PRIMARY KEY (org_id, room_id, user_id),
    FOREIGN KEY (org_id, room_id) REFERENCES collaboration_rooms (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX collaboration_room_members_user_idx ON collaboration_room_members (org_id, user_id, room_id);

CREATE TABLE collaboration_room_messages (
    org_id uuid NOT NULL,
    room_id uuid NOT NULL,
    id uuid NOT NULL,
    author_id uuid NOT NULL,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 128),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (org_id, room_id, id),
    UNIQUE (org_id, room_id, author_id, client_id),
    FOREIGN KEY (org_id, room_id) REFERENCES collaboration_rooms (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, author_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX collaboration_room_messages_page_idx ON collaboration_room_messages (org_id, room_id, created_at DESC, id DESC);

CREATE TABLE collaboration_room_artifacts (
    org_id uuid NOT NULL,
    room_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL,
    source_workspace_id uuid NOT NULL,
    source_path text NOT NULL,
    source_author_id uuid,
    source_run_id uuid,
    source_skill text,
    shared_by uuid NOT NULL,
    client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 128),
    ready boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (org_id, room_id, id),
    UNIQUE (org_id, room_id, shared_by, client_id),
    FOREIGN KEY (org_id, room_id) REFERENCES collaboration_rooms (org_id, id) ON DELETE CASCADE
);

ALTER TABLE collaboration_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration_room_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration_room_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration_room_artifacts ENABLE ROW LEVEL SECURITY;

-- Query the membership table as its owner so policies can test membership on
-- that same table without recursive policy evaluation. Only the scoped
-- subject can check their own membership, including active account status.
CREATE FUNCTION collaboration_room_member(target_org uuid, target_room uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
    AS $$
      SELECT target_org = nullif(current_setting('app.org_id', true), '')::uuid
        AND EXISTS (
          SELECT 1 FROM public.collaboration_room_members m
          JOIN public.users u ON (u.org_id, u.id) = (m.org_id, m.user_id)
          WHERE m.org_id = target_org AND m.room_id = target_room
            AND m.user_id = nullif(current_setting('app.collaboration_user_id', true), '')::uuid
            AND u.status = 'active'
        )
    $$;
REVOKE ALL ON FUNCTION collaboration_room_member(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration_room_member(uuid, uuid) TO deos_app;

CREATE POLICY collaboration_room_read ON collaboration_rooms FOR SELECT
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND (collaboration_room_member(org_id, id) OR EXISTS (
            SELECT 1 FROM users u WHERE u.org_id = collaboration_rooms.org_id
                AND u.id = collaboration_rooms.owner_id
                AND u.id = nullif(current_setting('app.collaboration_user_id', true), '')::uuid
                AND u.status = 'active'
        )));
CREATE POLICY collaboration_room_create ON collaboration_rooms FOR INSERT
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND owner_id = nullif(current_setting('app.collaboration_user_id', true), '')::uuid
        AND EXISTS (SELECT 1 FROM users u WHERE u.org_id = collaboration_rooms.org_id
            AND u.id = collaboration_rooms.owner_id AND u.status = 'active'));

CREATE POLICY collaboration_member_read ON collaboration_room_members FOR SELECT
    USING (collaboration_room_member(org_id, room_id));
CREATE POLICY collaboration_member_add ON collaboration_room_members FOR INSERT
    WITH CHECK (EXISTS (
        SELECT 1 FROM collaboration_rooms r
        JOIN users u ON u.org_id = r.org_id AND u.id = collaboration_room_members.user_id
        WHERE r.org_id = collaboration_room_members.org_id AND r.id = collaboration_room_members.room_id
            AND r.owner_id = nullif(current_setting('app.collaboration_user_id', true), '')::uuid
            AND u.status = 'active'
    ));
CREATE POLICY collaboration_member_remove ON collaboration_room_members FOR DELETE
    USING (EXISTS (
        SELECT 1 FROM collaboration_rooms r
        WHERE r.org_id = collaboration_room_members.org_id AND r.id = collaboration_room_members.room_id
            AND r.owner_id = nullif(current_setting('app.collaboration_user_id', true), '')::uuid
            AND r.owner_id <> collaboration_room_members.user_id
    ));

CREATE POLICY collaboration_message_read ON collaboration_room_messages FOR SELECT
    USING (collaboration_room_member(org_id, room_id));
CREATE POLICY collaboration_message_post ON collaboration_room_messages FOR INSERT
    WITH CHECK (collaboration_room_member(org_id, room_id)
        AND author_id = nullif(current_setting('app.collaboration_user_id', true), '')::uuid);

CREATE POLICY collaboration_artifact_read ON collaboration_room_artifacts FOR SELECT
    USING (collaboration_room_member(org_id, room_id)
        AND (ready OR shared_by = nullif(current_setting('app.collaboration_user_id', true), '')::uuid));
CREATE POLICY collaboration_artifact_share ON collaboration_room_artifacts FOR INSERT
    WITH CHECK (collaboration_room_member(org_id, room_id) AND NOT ready
        AND shared_by = nullif(current_setting('app.collaboration_user_id', true), '')::uuid);
CREATE POLICY collaboration_artifact_publish ON collaboration_room_artifacts FOR UPDATE
    USING (collaboration_room_member(org_id, room_id) AND NOT ready
        AND shared_by = nullif(current_setting('app.collaboration_user_id', true), '')::uuid)
    WITH CHECK (collaboration_room_member(org_id, room_id) AND ready
        AND shared_by = nullif(current_setting('app.collaboration_user_id', true), '')::uuid);

GRANT SELECT, INSERT ON collaboration_rooms, collaboration_room_messages, collaboration_room_artifacts TO deos_app;
GRANT UPDATE (ready) ON collaboration_room_artifacts TO deos_app;
GRANT SELECT, INSERT, DELETE ON collaboration_room_members TO deos_app;
