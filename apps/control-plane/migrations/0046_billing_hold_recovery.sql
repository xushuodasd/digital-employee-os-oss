CREATE INDEX IF NOT EXISTS billing_reservations_held_created_idx
    ON billing_reservations (created_at, id)
    WHERE status = 'held';
