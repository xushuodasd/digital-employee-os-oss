ALTER TABLE qiyao_pilot_invites
    ADD COLUMN grant_points bigint CHECK (grant_points BETWEEN 1 AND 900719925474),
    ADD COLUMN issued_by uuid;

ALTER TABLE billing_ledger
    ADD COLUMN qiyao_settlement jsonb CHECK (qiyao_settlement IS NULL OR jsonb_typeof(qiyao_settlement) = 'object');
