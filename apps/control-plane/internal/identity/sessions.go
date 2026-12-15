package identity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	Browser = "browser"
	Desktop = "qiyao-desktop"
)

var ErrInvalid = errors.New("invalid or expired account session")

type Session struct {
	ID         string     `json:"id"`
	OrgID      string     `json:"-"`
	UserID     string     `json:"-"`
	Client     string     `json:"client"`
	Label      string     `json:"label"`
	CreatedAt  time.Time  `json:"createdAt"`
	LastSeenAt time.Time  `json:"lastSeenAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
}

type Sessions struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Sessions { return &Sessions{pool: pool} }

func Token() string {
	var random [32]byte
	rand.Read(random[:])
	return base64.RawURLEncoding.EncodeToString(random[:])
}

func Digest(value string) []byte {
	digest := sha256.Sum256([]byte(value))
	return digest[:]
}

func Challenge(verifier string) string {
	return base64.RawURLEncoding.EncodeToString(Digest(verifier))
}

const sessionFields = "s.id, s.org_id, s.user_id, s.client, s.label, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at"
const activeAccount = `s.revoked_at IS NULL AND s.expires_at > now()
	AND auth_session_account_active(s.org_id,s.user_id)`

func (s *Session) fields() []any {
	return []any{&s.ID, &s.OrgID, &s.UserID, &s.Client, &s.Label, &s.CreatedAt, &s.LastSeenAt, &s.ExpiresAt, &s.RevokedAt}
}

func invalidIfMissing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrInvalid
	}
	return err
}

func create(ctx context.Context, tx pgx.Tx, org, user, client, label string, lifetime time.Duration) (Session, string, error) {
	var session Session
	raw := Token()
	err := tx.QueryRow(ctx, `INSERT INTO auth_sessions AS s (org_id, user_id, client, label, expires_at)
		SELECT $1, $2, $3, $4, now() + $5::int * interval '1 second'
		WHERE auth_session_lock_active_account($1,$2)
		RETURNING `+sessionFields, org, user, client, label, int(lifetime.Seconds())).Scan(session.fields()...)
	if err != nil {
		return Session{}, "", invalidIfMissing(err)
	}
	_, err = tx.Exec(ctx, "INSERT INTO auth_session_tokens(hash, session_id) VALUES ($1, $2)", Digest(raw), session.ID)
	return session, raw, err
}

func (a *Sessions) NewBrowser(ctx context.Context, org, user string) (Session, string, error) {
	var session Session
	var raw string
	err := pgx.BeginFunc(ctx, a.pool, func(tx pgx.Tx) error {
		var err error
		session, raw, err = create(ctx, tx, org, user, Browser, "Web 浏览器", 12*time.Hour)
		return err
	})
	return session, raw, err
}

func (a *Sessions) Browser(ctx context.Context, raw string) (Session, error) {
	var session Session
	err := a.pool.QueryRow(ctx, "SELECT "+sessionFields+` FROM auth_sessions s
		JOIN auth_session_tokens t ON t.session_id=s.id
		WHERE t.hash=$1 AND t.used_at IS NULL AND s.client='browser' AND `+activeAccount,
		Digest(raw)).Scan(session.fields()...)
	return session, invalidIfMissing(err)
}

func (a *Sessions) OrgName(ctx context.Context, org string) (string, error) {
	var name string
	err := db.WithTenant(ctx, a.pool, org, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, "SELECT name FROM orgs WHERE id=$1", org).Scan(&name)
	})
	return name, err
}

func (a *Sessions) Check(ctx context.Context, id, org, user string) error {
	var exists bool
	err := a.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM auth_sessions s WHERE s.id=$1 AND s.org_id=$2 AND s.user_id=$3 AND "+activeAccount+")",
		id, org, user).Scan(&exists)
	if err == nil && !exists {
		return ErrInvalid
	}
	return err
}

func (a *Sessions) NewCode(ctx context.Context, browserID, redirect, challenge, label string) (string, error) {
	code := Token()
	tag, err := a.pool.Exec(ctx, `INSERT INTO auth_desktop_codes(hash,browser_id,redirect_uri,challenge,label,expires_at)
		SELECT $1,s.id,$3,$4,$5,now()+interval '2 minutes' FROM auth_sessions s WHERE s.id=$2 AND s.client='browser' AND `+activeAccount,
		Digest(code), browserID, redirect, challenge, label)
	if err == nil && tag.RowsAffected() != 1 {
		err = ErrInvalid
	}
	return code, err
}

func (a *Sessions) Exchange(ctx context.Context, code, redirect, challenge string) (Session, string, error) {
	var session Session
	var raw string
	err := pgx.BeginFunc(ctx, a.pool, func(tx pgx.Tx) error {
		var org, user, label string
		err := tx.QueryRow(ctx, `DELETE FROM auth_desktop_codes c USING auth_sessions s
			WHERE c.hash=$1 AND c.redirect_uri=$2 AND c.challenge=$3 AND c.expires_at > now()
			AND c.browser_id=s.id AND `+activeAccount+" RETURNING s.org_id,s.user_id,c.label",
			Digest(code), redirect, challenge).Scan(&org, &user, &label)
		if err != nil {
			return invalidIfMissing(err)
		}
		session, raw, err = create(ctx, tx, org, user, Desktop, label, 30*24*time.Hour)
		return err
	})
	return session, raw, err
}

func (a *Sessions) Refresh(ctx context.Context, raw string) (Session, string, error) {
	var session Session
	var next string
	replayed := false
	err := pgx.BeginFunc(ctx, a.pool, func(tx pgx.Tx) error {
		var used *time.Time
		err := tx.QueryRow(ctx, "SELECT "+sessionFields+`,t.used_at FROM auth_sessions s JOIN auth_session_tokens t ON t.session_id=s.id
			WHERE t.hash=$1 AND s.client='qiyao-desktop' AND `+activeAccount+" FOR UPDATE OF s,t", Digest(raw)).
			Scan(append(session.fields(), &used)...)
		if err != nil {
			return invalidIfMissing(err)
		}
		if used != nil {
			replayed = true
			_, err = tx.Exec(ctx, "UPDATE auth_sessions SET revoked_at=now() WHERE id=$1", session.ID)
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE auth_session_tokens SET used_at=now() WHERE hash=$1", Digest(raw)); err != nil {
			return err
		}
		next = Token()
		if _, err := tx.Exec(ctx, "INSERT INTO auth_session_tokens(hash, session_id) VALUES ($1,$2)", Digest(next), session.ID); err != nil {
			return err
		}
		return tx.QueryRow(ctx, "UPDATE auth_sessions SET last_seen_at=now() WHERE id=$1 RETURNING last_seen_at", session.ID).
			Scan(&session.LastSeenAt)
	})
	if err == nil && replayed {
		err = ErrInvalid
	}
	return session, next, err
}

func (a *Sessions) RevokeToken(ctx context.Context, raw, client string) error {
	_, err := a.pool.Exec(ctx, `UPDATE auth_sessions s SET revoked_at=now()
		FROM auth_session_tokens t WHERE t.hash=$1 AND t.session_id=s.id AND s.client=$2 AND s.revoked_at IS NULL`,
		Digest(raw), client)
	return err
}

func (a *Sessions) List(ctx context.Context, org, user string) ([]Session, error) {
	rows, err := a.pool.Query(ctx, "SELECT "+sessionFields+` FROM auth_sessions s
		WHERE s.org_id=$1 AND s.user_id=$2 AND s.client='qiyao-desktop'
		AND s.expires_at > now() AND s.revoked_at IS NULL ORDER BY s.last_seen_at DESC LIMIT 100`, org, user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]Session, 0)
	for rows.Next() {
		var session Session
		if err := rows.Scan(session.fields()...); err != nil {
			return nil, err
		}
		result = append(result, session)
	}
	return result, rows.Err()
}

func (a *Sessions) Revoke(ctx context.Context, org, user, sessionID string) (bool, error) {
	tag, err := a.pool.Exec(ctx, `UPDATE auth_sessions SET revoked_at=now() WHERE id=$1
		AND org_id=$2 AND user_id=$3 AND client='qiyao-desktop' AND revoked_at IS NULL`, sessionID, org, user)
	return tag.RowsAffected() == 1, err
}

func (a *Sessions) Prune(ctx context.Context) error {
	if _, err := a.pool.Exec(ctx, "DELETE FROM auth_desktop_codes WHERE expires_at <= now()"); err != nil {
		return err
	}
	_, err := a.pool.Exec(ctx, "DELETE FROM auth_sessions WHERE expires_at < now() - interval '1 day'")
	return err
}

func ValidCredential(value string) bool {
	if len(value) != 43 || strings.ContainsAny(value, "\r\n") {
		return false
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return err == nil && len(data) == 32
}
