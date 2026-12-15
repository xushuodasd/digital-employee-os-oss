-- Keep Deck receipts independent from legacy app install and wallet replay keys.
CREATE TABLE deck_create_receipts (
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    client_key text NOT NULL CHECK (client_key ~ '^[A-Za-z0-9_.:-]{1,128}$'),
    request_hash text NOT NULL CHECK (length(request_hash) = 64),
    deck_id uuid REFERENCES decks (id) ON DELETE CASCADE,
    response jsonb,
    CHECK ((deck_id IS NULL) = (response IS NULL)),
    PRIMARY KEY (org_id, actor_id, client_key),
    FOREIGN KEY (org_id, actor_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

ALTER TABLE deck_create_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY deck_create_receipt_isolation ON deck_create_receipts
    USING (
        org_id = nullif(current_setting('app.org_id', true), '')::uuid
        AND actor_id = nullif(current_setting('app.deck_creator_id', true), '')::uuid
    );
GRANT SELECT, INSERT, UPDATE ON deck_create_receipts TO deos_app;
