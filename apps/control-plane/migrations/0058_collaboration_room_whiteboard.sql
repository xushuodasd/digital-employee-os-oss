CREATE TABLE collaboration_room_whiteboards (
    org_id uuid NOT NULL,
    room_id uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    data json NOT NULL CHECK (json_typeof(data) = 'object' AND octet_length(data::text) <= 262144),
    PRIMARY KEY (org_id, room_id),
    FOREIGN KEY (org_id, room_id) REFERENCES collaboration_rooms (org_id, id) ON DELETE CASCADE
);

ALTER TABLE collaboration_room_whiteboards ENABLE ROW LEVEL SECURITY;
CREATE POLICY collaboration_whiteboard_member ON collaboration_room_whiteboards
    USING (collaboration_room_member(org_id, room_id))
    WITH CHECK (collaboration_room_member(org_id, room_id));

GRANT SELECT, INSERT ON collaboration_room_whiteboards TO deos_app;
GRANT UPDATE (revision, data) ON collaboration_room_whiteboards TO deos_app;
