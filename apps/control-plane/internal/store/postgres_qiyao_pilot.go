package store

import (
	"context"
	"errors"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var _ PilotStore = (*Postgres)(nil)

type pilotEnrollment struct {
	Tier      string
	ExpiresAt time.Time
}

func lockPilot(ctx context.Context, tx pgx.Tx, orgID string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('qiyao-pilot:' || $1::text::uuid::text, 0))`, orgID)
	return err
}

func loadPilotTx(ctx context.Context, tx pgx.Tx, orgID string) (pilotEnrollment, error) {
	var pilot pilotEnrollment
	err := tx.QueryRow(ctx, `SELECT tier, expires_at FROM qiyao_pilots WHERE org_id = $1`, orgID).
		Scan(&pilot.Tier, &pilot.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return pilot, ErrNotFound
	}
	return pilot, err
}

func hasPilotSeatTx(ctx context.Context, tx pgx.Tx, orgID, userID string) (bool, error) {
	if userID == "" {
		return false, nil
	}
	var seat bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (
		SELECT 1 FROM qiyao_pilot_seats s JOIN users u ON u.id = s.user_id AND u.org_id = s.org_id
		WHERE s.org_id = $1 AND s.user_id = $2 AND u.status = 'active'
	)`, orgID, userID).Scan(&seat)
	return seat, err
}

func (p *Postgres) CheckPilotAdmission(ctx context.Context, orgID, userID string, enforce bool) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		pilot, err := loadPilotTx(ctx, tx, orgID)
		if errors.Is(err, ErrNotFound) {
			if enforce {
				return ErrPilotRequired
			}
			return nil
		}
		if err != nil {
			return err
		}
		if !pilot.ExpiresAt.After(time.Now().UTC()) {
			return ErrPilotExpired
		}
		seated, err := hasPilotSeatTx(ctx, tx, orgID, userID)
		if err == nil && !seated {
			return ErrPilotRequired
		}
		return err
	})
}

func (p *Postgres) PilotStatus(ctx context.Context, orgID, userID string, admin bool) (domain.PilotStatus, error) {
	var status domain.PilotStatus
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		status, err = pilotStatusTx(ctx, tx, orgID, userID, admin, time.Now().UTC())
		return err
	})
	return status, err
}

func pilotStatusTx(ctx context.Context, tx pgx.Tx, orgID, userID string, admin bool, now time.Time) (domain.PilotStatus, error) {
	status := domain.PilotStatus{Status: "uninvited"}
	pilot, err := loadPilotTx(ctx, tx, orgID)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return status, err
	}
	status.Managed = err == nil
	seated, err := hasPilotSeatTx(ctx, tx, orgID, userID)
	if err != nil {
		return status, err
	}
	if !seated {
		err := tx.QueryRow(ctx, `SELECT tier, expires_at FROM qiyao_pilot_invites
			WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL AND redeemed_at IS NULL AND expires_at > $3
			ORDER BY created_at DESC LIMIT 1`, orgID, userID, now).Scan(&status.Tier, &status.ExpiresAt)
		if err == nil {
			status.Status = "invited"
			policy, _ := domain.PilotTierPolicy(status.Tier)
			status.SeatLimit = policy.Seats
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return status, err
		}
		return status, nil
	}
	status.Status = "active"
	if !pilot.ExpiresAt.After(now) {
		status.Status = "expired"
	}
	policy, _ := domain.PilotTierPolicy(pilot.Tier)
	status.Tier, status.SeatLimit, status.ExpiresAt = pilot.Tier, policy.Seats, &pilot.ExpiresAt
	wallet, err := getWalletTx(ctx, tx, orgID)
	if err != nil {
		return status, err
	}
	status.Wallet = &wallet
	remaining, err := pilotCreditRemainingTx(ctx, tx, orgID, pilot.Tier)
	if err != nil {
		return status, err
	}
	status.RemainingCreditMicros = &remaining
	status.RequestLimitMicros = &policy.RequestMicros
	status.CanViewCreditRequests = pilot.Tier != domain.PilotTeam || admin
	if status.Status == "active" && status.CanViewCreditRequests && remaining > 0 {
		status.CanRequestCredit, err = pilotCreditNeededTx(ctx, tx, wallet)
		if err != nil {
			return status, err
		}
	}
	return status, nil
}

const pilotInviteFields = `id, user_id, tier, expires_at,
	CASE WHEN redeemed_at IS NOT NULL THEN 'redeemed' WHEN revoked_at IS NOT NULL THEN 'revoked'
	WHEN expires_at <= now() THEN 'expired' ELSE 'issued' END,
	grant_points, COALESCE(issued_by::text, '')`

func scanPilotInvite(row pgx.Row) (domain.PilotInvite, error) {
	var invite domain.PilotInvite
	var grantPoints *int64
	err := row.Scan(&invite.ID, &invite.UserID, &invite.Tier, &invite.ExpiresAt, &invite.Status, &grantPoints, &invite.IssuedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return invite, ErrNotFound
	}
	if err == nil {
		if grantPoints == nil {
			policy, _ := domain.PilotTierPolicy(invite.Tier)
			invite.GrantPoints = policy.InitialMicros / domain.QiyaoMicrosPerPoint
		} else {
			invite.GrantPoints = *grantPoints
		}
	}
	return invite, err
}

func (p *Postgres) ListPilotInvites(ctx context.Context, orgID string) ([]domain.PilotInvite, error) {
	items := []domain.PilotInvite{}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+pilotInviteFields+` FROM qiyao_pilot_invites WHERE org_id = $1
			ORDER BY created_at DESC, id DESC LIMIT 100`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			invite, err := scanPilotInvite(rows)
			if err != nil {
				return err
			}
			items = append(items, invite)
		}
		return rows.Err()
	})
	return items, err
}

func (p *Postgres) CreatePilotInvite(ctx context.Context, orgID, actorID, userID, tier, traceID string, digest []byte, grantPoints int64) (domain.PilotInvite, error) {
	if _, valid := domain.PilotTierPolicy(tier); !valid || grantPoints < 1 || grantPoints > domain.MaxQiyaoGrantPoints {
		return domain.PilotInvite{}, ErrValidation
	}
	var invite domain.PilotInvite
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockPilot(ctx, tx, orgID); err != nil {
			return err
		}
		now := time.Now().UTC()
		var target string
		err := tx.QueryRow(ctx, `SELECT id FROM users WHERE org_id = $1 AND id = $2 AND status = 'active' FOR SHARE`, orgID, userID).Scan(&target)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		pilot, err := loadPilotTx(ctx, tx, orgID)
		if err == nil {
			if !pilot.ExpiresAt.After(now) {
				return ErrPilotExpired
			}
			if pilot.Tier != tier {
				return ErrConflict
			}
			seated, err := hasPilotSeatTx(ctx, tx, orgID, userID)
			if err != nil {
				return err
			}
			if seated {
				return ErrConflict
			}
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		// Reissue invalidates the previous unconsumed code for this account.
		if _, err := tx.Exec(ctx, `UPDATE qiyao_pilot_invites SET revoked_at = $3
			WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL AND redeemed_at IS NULL AND expires_at > $3`, orgID, userID, now); err != nil {
			return err
		}
		invite, err = scanPilotInvite(tx.QueryRow(ctx, `INSERT INTO qiyao_pilot_invites
			(id, org_id, user_id, tier, digest, created_at, expires_at, grant_points, issued_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING `+pilotInviteFields,
			uuid.NewString(), orgID, userID, tier, digest, now, now.Add(72*time.Hour), grantPoints, actorID))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "pilot.invite.issue", "pilot_invite", invite.ID, "", traceID)
	})
	return invite, err
}

func (p *Postgres) RevokePilotInvite(ctx context.Context, orgID, actorID, inviteID, traceID string) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockPilot(ctx, tx, orgID); err != nil {
			return err
		}
		invite, err := scanPilotInvite(tx.QueryRow(ctx, `SELECT `+pilotInviteFields+` FROM qiyao_pilot_invites WHERE org_id = $1 AND id = $2`, orgID, inviteID))
		if err != nil {
			return err
		}
		if invite.Status == "revoked" {
			return nil
		}
		if invite.Status != "issued" {
			return ErrConflict
		}
		if _, err := tx.Exec(ctx, `UPDATE qiyao_pilot_invites SET revoked_at = now() WHERE org_id = $1 AND id = $2`, orgID, inviteID); err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "pilot.invite.revoke", "pilot_invite", inviteID, "", traceID)
	})
}

func (p *Postgres) RedeemPilotInvite(ctx context.Context, orgID, userID, traceID string, digest []byte, admin bool) (domain.PilotStatus, error) {
	var status domain.PilotStatus
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockPilot(ctx, tx, orgID); err != nil {
			return err
		}
		now := time.Now().UTC()
		invite, err := scanPilotInvite(tx.QueryRow(ctx, `SELECT `+pilotInviteFields+` FROM qiyao_pilot_invites
			WHERE org_id = $1 AND user_id = $2 AND digest = $3`, orgID, userID, digest))
		if err != nil {
			return err
		}
		if invite.Status == "redeemed" {
			status, err = pilotStatusTx(ctx, tx, orgID, userID, admin, now)
			return err
		}
		if invite.Status != "issued" {
			return ErrNotFound
		}
		var member string
		if err := tx.QueryRow(ctx, `SELECT id FROM users WHERE org_id = $1 AND id = $2 AND status = 'active' FOR SHARE`, orgID, userID).Scan(&member); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrForbidden
			}
			return err
		}
		policy, _ := domain.PilotTierPolicy(invite.Tier)
		pilot, err := loadPilotTx(ctx, tx, orgID)
		if errors.Is(err, ErrNotFound) {
			if _, err := tx.Exec(ctx, `INSERT INTO qiyao_pilots (org_id, tier, opened_at, expires_at)
				VALUES ($1, $2, $3, $4)`, orgID, invite.Tier, now, now.Add(policy.Duration)); err != nil {
				return err
			}
			if err := grantPilotCreditTx(ctx, tx, orgID, "pilot:initial", "pilot_initial", invite.GrantPoints*domain.QiyaoMicrosPerPoint); err != nil {
				return err
			}
		} else if err != nil {
			return err
		} else if !pilot.ExpiresAt.After(now) {
			return ErrPilotExpired
		} else if pilot.Tier != invite.Tier {
			return ErrConflict
		}
		var seats int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM qiyao_pilot_seats WHERE org_id = $1`, orgID).Scan(&seats); err != nil {
			return err
		}
		if seats >= policy.Seats {
			return ErrPilotSeatLimit
		}
		if _, err := tx.Exec(ctx, `INSERT INTO qiyao_pilot_seats (org_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, orgID, userID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE qiyao_pilot_invites SET redeemed_at = $3 WHERE org_id = $1 AND id = $2`, orgID, invite.ID, now); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, userID, "pilot.invite.redeem", "pilot_invite", invite.ID, "", traceID); err != nil {
			return err
		}
		status, err = pilotStatusTx(ctx, tx, orgID, userID, admin, now)
		return err
	})
	return status, err
}

func grantPilotCreditTx(ctx context.Context, tx pgx.Tx, orgID, id, entryType string, amount int64) error {
	wallet, err := addWalletCreditTx(ctx, tx, orgID, amount)
	if err != nil {
		return err
	}
	return insertLedgerTx(ctx, tx, ledgerRecord{
		OrgID: orgID, RequestID: id, EntryType: entryType, AmountMicros: amount, Wallet: wallet,
	})
}
