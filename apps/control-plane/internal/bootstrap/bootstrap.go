package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"net/mail"
	"regexp"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

var (
	ErrValidation = errors.New("validation")
	ErrConflict   = errors.New("conflict")
)

var slugPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{1,63}$`)

type Options struct {
	OrgName     string
	OrgSlug     string
	Email       string
	Password    string
	DisplayName string
	Role        string
}

type Result struct {
	OrgID       string
	UserID      string
	UserCreated bool
}

func (o Options) Normalize() Options {
	o.OrgName = strings.TrimSpace(o.OrgName)
	o.OrgSlug = strings.ToLower(strings.TrimSpace(o.OrgSlug))
	o.Email = strings.ToLower(strings.TrimSpace(o.Email))
	o.DisplayName = strings.TrimSpace(o.DisplayName)
	o.Role = strings.ToLower(strings.TrimSpace(o.Role))
	if o.Role == "" {
		o.Role = "owner"
	}
	if o.DisplayName == "" {
		if at := strings.Index(o.Email, "@"); at > 0 {
			o.DisplayName = o.Email[:at]
		}
	}
	return o
}

func (o Options) Validate() error {
	if o.OrgName == "" {
		return fmt.Errorf("%w: org name is required", ErrValidation)
	}
	if !slugPattern.MatchString(o.OrgSlug) {
		return fmt.Errorf("%w: org slug must match %s", ErrValidation, slugPattern)
	}
	address, err := mail.ParseAddress(o.Email)
	if err != nil || address.Address != o.Email {
		return fmt.Errorf("%w: invalid email", ErrValidation)
	}
	if len(o.Password) < 8 {
		return fmt.Errorf("%w: password must be at least 8 characters", ErrValidation)
	}
	if o.Role == "" {
		return fmt.Errorf("%w: role is required", ErrValidation)
	}
	return nil
}

func Run(ctx context.Context, pool *pgxpool.Pool, opts Options) (Result, error) {
	opts = opts.Normalize()
	if err := opts.Validate(); err != nil {
		return Result{}, err
	}

	passwordHash, err := bcrypt.GenerateFromPassword([]byte(opts.Password), 10)
	if err != nil {
		return Result{}, fmt.Errorf("hash password: %w", err)
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("begin bootstrap tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	var orgID string
	if err := tx.QueryRow(ctx, `
		INSERT INTO orgs (name, slug)
		VALUES ($1, $2)
		ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
		RETURNING id
	`, opts.OrgName, opts.OrgSlug).Scan(&orgID); err != nil {
		return Result{}, fmt.Errorf("upsert org: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO wallets (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING
	`, orgID); err != nil {
		return Result{}, fmt.Errorf("ensure wallet: %w", err)
	}

	var roleExists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM roles WHERE id = $1)`, opts.Role).Scan(&roleExists); err != nil {
		return Result{}, fmt.Errorf("check role: %w", err)
	}
	if !roleExists {
		return Result{}, fmt.Errorf("%w: role %q not found", ErrValidation, opts.Role)
	}

	var userID string
	var existingOrgID string
	userCreated := false
	err = tx.QueryRow(ctx, `
		SELECT id, org_id FROM users WHERE lower(email) = lower($1)
	`, opts.Email).Scan(&userID, &existingOrgID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if err := tx.QueryRow(ctx, `
			INSERT INTO users (org_id, email, password_hash, display_name)
			VALUES ($1, $2, $3, $4)
			RETURNING id
		`, orgID, opts.Email, string(passwordHash), opts.DisplayName).Scan(&userID); err != nil {
			return Result{}, fmt.Errorf("create user: %w", err)
		}
		userCreated = true
	case err != nil:
		return Result{}, fmt.Errorf("lookup user: %w", err)
	case existingOrgID != orgID:
		return Result{}, fmt.Errorf("%w: email already belongs to another org", ErrConflict)
	}

	rows, err := tx.Query(ctx, `SELECT role_id FROM user_roles WHERE user_id = $1`, userID)
	if err != nil {
		return Result{}, fmt.Errorf("load roles: %w", err)
	}
	existingRoles := make([]string, 0, 2)
	for rows.Next() {
		var role string
		if err := rows.Scan(&role); err != nil {
			rows.Close()
			return Result{}, fmt.Errorf("scan role: %w", err)
		}
		existingRoles = append(existingRoles, role)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return Result{}, fmt.Errorf("load roles: %w", err)
	}
	if first, second, conflict := domain.AdminRoleConflict(append(existingRoles, opts.Role)); conflict {
		return Result{}, fmt.Errorf("%w: role %q conflicts with existing %q", ErrValidation, second, first)
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO user_roles (user_id, role_id, org_id)
		VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING
	`, userID, opts.Role, orgID); err != nil {
		return Result{}, fmt.Errorf("assign role: %w", err)
	}

	// 核心最小化：新租户仅预装应用市场，作为下载其他应用的唯一入口。
	if _, err := tx.Exec(ctx, `
		INSERT INTO app_installs (org_id, app_id, version, status, granted_scopes, installed_by, plan)
		SELECT $1, a.id, a.version, 'installed', ARRAY['app.read'], $2, 'free'
		FROM apps a
		WHERE a.id = 'app-store'
		ON CONFLICT (org_id, app_id) DO NOTHING
	`, orgID, userID); err != nil {
		return Result{}, fmt.Errorf("install app store: %w", err)
	}

	if err := store.InsertAudit(
		ctx, tx, orgID, userID, "bootstrap.provision", "user", userID, "", "bootstrap",
	); err != nil {
		return Result{}, fmt.Errorf("write audit: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return Result{}, fmt.Errorf("commit bootstrap: %w", err)
	}

	return Result{OrgID: orgID, UserID: userID, UserCreated: userCreated}, nil
}
