package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

func (p *Postgres) ListRoleDefinitions(ctx context.Context, orgID string) ([]domain.RoleDefinition, error) {
	counts := make(map[string]int)
	custom := make([]domain.RoleDefinition, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT role_id, count(DISTINCT user_id)
			FROM user_roles
			WHERE org_id = $1 AND (expires_at IS NULL OR expires_at > now())
			GROUP BY role_id
		`, orgID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var roleID string
			var count int
			if err := rows.Scan(&roleID, &count); err != nil {
				rows.Close()
				return err
			}
			counts[roleID] = count
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		rows, err = tx.Query(ctx, `
			SELECT id, name, description, permissions, created_at, updated_at
			FROM roles
			WHERE org_id = $1 AND NOT is_system
			ORDER BY name
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var definition domain.RoleDefinition
			if err := rows.Scan(
				&definition.ID, &definition.Name, &definition.Description,
				&definition.Permissions, &definition.CreatedAt, &definition.UpdatedAt,
			); err != nil {
				return err
			}
			definition.System = false
			definition.OrgID = orgID
			custom = append(custom, definition)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list role definitions: %w", err)
	}

	result := make([]domain.RoleDefinition, 0, len(domain.SystemRoleDefinitions)+len(custom))
	for _, definition := range domain.SystemRoleDefinitions {
		copy := definition
		copy.Permissions = append([]string(nil), definition.Permissions...)
		copy.MemberCount = counts[definition.ID]
		result = append(result, copy)
	}
	for index := range custom {
		custom[index].MemberCount = counts[custom[index].ID]
	}
	return append(result, custom...), nil
}

func (p *Postgres) CreateRoleDefinition(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.RoleInput,
) (domain.RoleDefinition, error) {
	if err := domain.ValidateRoleInput(input, true); err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	permissions, err := domain.ValidateCustomRolePermissions(input.Permissions)
	if err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	roleID := strings.TrimSpace(input.ID)
	if !strings.HasPrefix(roleID, "custom_") {
		roleID = "custom_" + roleID
	}

	var definition domain.RoleDefinition
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			INSERT INTO roles (id, name, org_id, description, permissions, is_system)
			VALUES ($1, $2, $3, $4, $5, false)
			ON CONFLICT (id) DO NOTHING
			RETURNING id, name, description, permissions, created_at, updated_at
		`, roleID, strings.TrimSpace(input.Name), orgID, strings.TrimSpace(input.Description), permissions).Scan(
			&definition.ID, &definition.Name, &definition.Description,
			&definition.Permissions, &definition.CreatedAt, &definition.UpdatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConflict
		}
		if err != nil {
			return err
		}
		definition.OrgID = orgID
		return insertAudit(ctx, tx, orgID, actorID, "role.create", "role", roleID, "", traceID)
	})
	if err != nil {
		return domain.RoleDefinition{}, err
	}
	return definition, nil
}

func (p *Postgres) UpdateRoleDefinition(
	ctx context.Context,
	orgID, actorID, traceID, roleID string,
	input domain.RoleInput,
) (domain.RoleDefinition, error) {
	if _, ok := domain.SystemRoleByID(roleID); ok {
		return domain.RoleDefinition{}, ErrForbidden
	}
	if err := domain.ValidateRoleInput(input, false); err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	permissions, err := domain.ValidateCustomRolePermissions(input.Permissions)
	if err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}

	var definition domain.RoleDefinition
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE roles
			SET name = $3, description = $4, permissions = $5, updated_at = now()
			WHERE id = $1 AND org_id = $2 AND NOT is_system
			RETURNING id, name, description, permissions, created_at, updated_at
		`, roleID, orgID, strings.TrimSpace(input.Name), strings.TrimSpace(input.Description), permissions).Scan(
			&definition.ID, &definition.Name, &definition.Description,
			&definition.Permissions, &definition.CreatedAt, &definition.UpdatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		definition.OrgID = orgID
		return insertAudit(ctx, tx, orgID, actorID, "role.update", "role", roleID, "", traceID)
	})
	if err != nil {
		return domain.RoleDefinition{}, err
	}
	return definition, nil
}

func (p *Postgres) DeleteRoleDefinition(ctx context.Context, orgID, actorID, traceID, roleID string) error {
	if _, ok := domain.SystemRoleByID(roleID); ok {
		return ErrForbidden
	}
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var count int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM user_roles
			WHERE org_id = $1 AND role_id = $2 AND (expires_at IS NULL OR expires_at > now())
		`, orgID, roleID).Scan(&count); err != nil {
			return err
		}
		if count > 0 {
			return ErrConflict
		}
		result, err := tx.Exec(ctx, `
			DELETE FROM roles WHERE id = $1 AND org_id = $2 AND NOT is_system
		`, roleID, orgID)
		if err != nil {
			return err
		}
		if result.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "role.delete", "role", roleID, "", traceID)
	})
}

func (p *Postgres) CreateMember(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.MemberCreate,
) (domain.User, error) {
	email := strings.ToLower(strings.TrimSpace(input.Email))
	displayName := strings.TrimSpace(input.DisplayName)
	if email == "" || displayName == "" || len([]rune(input.Password)) < 8 {
		return domain.User{}, fmt.Errorf("%w: email, displayName and password (>=8) are required", ErrValidation)
	}
	if err := domain.ValidateDataScope(dataScope(input.DataScope)); err != nil {
		return domain.User{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	roles := make([]string, 0, len(input.Roles))
	for _, assignment := range input.Roles {
		roles = append(roles, assignment.RoleID)
	}
	if err := domain.ValidateTenantRoleAssignment(roles); err != nil {
		return domain.User{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
	if err != nil {
		return domain.User{}, fmt.Errorf("hash password: %w", err)
	}

	var userID string
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := ensureRolesExistTx(ctx, tx, orgID, roles); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			INSERT INTO users (org_id, email, password_hash, display_name, department, data_scope)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING id
		`, orgID, email, string(hash), displayName, strings.TrimSpace(input.Department), dataScope(input.DataScope)).Scan(&userID)
		if err != nil {
			var pgErr interface{ SQLState() string }
			if errors.As(err, &pgErr) && pgErr.SQLState() == "23505" {
				return ErrConflict
			}
			return err
		}
		if err := replaceUserRolesTx(ctx, tx, orgID, userID, actorID, input.Roles); err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "member.create", "user", userID, "", traceID)
	})
	if err != nil {
		return domain.User{}, err
	}
	return p.GetUser(ctx, orgID, userID)
}

func (p *Postgres) UpdateMember(
	ctx context.Context,
	orgID, actorID, traceID, userID string,
	input domain.MemberUpdate,
) (domain.User, error) {
	var user domain.User
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(ctx, `
			SELECT status FROM users WHERE id = $1 AND org_id = $2 FOR UPDATE
		`, userID, orgID).Scan(&status)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}

		if input.DisplayName != nil {
			name := strings.TrimSpace(*input.DisplayName)
			if name == "" || len([]rune(name)) > 60 {
				return fmt.Errorf("%w: displayName is invalid", ErrValidation)
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET display_name = $2 WHERE id = $1`, userID, name); err != nil {
				return err
			}
		}
		if input.Status != nil {
			next := strings.TrimSpace(*input.Status)
			if next != "active" && next != "disabled" {
				return fmt.Errorf("%w: status must be active or disabled", ErrValidation)
			}
			if next == "disabled" && userID == actorID {
				return fmt.Errorf("%w: cannot disable yourself", ErrValidation)
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET status = $2 WHERE id = $1`, userID, next); err != nil {
				return err
			}
		}
		if input.Department != nil {
			if _, err := tx.Exec(ctx, `UPDATE users SET department = $2 WHERE id = $1`, userID, strings.TrimSpace(*input.Department)); err != nil {
				return err
			}
		}
		if input.DataScope != nil {
			if err := domain.ValidateDataScope(*input.DataScope); err != nil {
				return fmt.Errorf("%w: %s", ErrValidation, err)
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET data_scope = $2 WHERE id = $1`, userID, *input.DataScope); err != nil {
				return err
			}
		}
		if input.Roles != nil {
			roles := make([]string, 0, len(*input.Roles))
			for _, assignment := range *input.Roles {
				roles = append(roles, assignment.RoleID)
			}
			if err := domain.ValidateTenantRoleAssignment(roles); err != nil {
				return fmt.Errorf("%w: %s", ErrValidation, err)
			}
			if err := ensureRolesExistTx(ctx, tx, orgID, roles); err != nil {
				return err
			}
			if err := ensureOwnerRemainsTx(ctx, tx, orgID, userID, roles); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM user_roles WHERE user_id = $1`, userID); err != nil {
				return err
			}
			if err := replaceUserRolesTx(ctx, tx, orgID, userID, actorID, *input.Roles); err != nil {
				return err
			}
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "member.update", "user", userID, "", traceID); err != nil {
			return err
		}
		// Build the result inside the write transaction so revocation does not depend on a second database call.
		user, err = readUserTx(ctx, tx, userID)
		return err
	})
	if err != nil {
		return domain.User{}, err
	}
	return user, nil
}

func ensureRolesExistTx(ctx context.Context, tx pgx.Tx, orgID string, roles []string) error {
	for _, roleID := range roles {
		if _, ok := domain.SystemRoleByID(roleID); ok {
			continue
		}
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM roles WHERE id = $1 AND org_id = $2 AND NOT is_system
			)
		`, roleID, orgID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return fmt.Errorf("%w: role %s not found", ErrValidation, roleID)
		}
	}
	return nil
}

func replaceUserRolesTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, userID, actorID string,
	assignments []domain.RoleAssignment,
) error {
	for _, assignment := range assignments {
		if _, err := tx.Exec(ctx, `
			INSERT INTO user_roles (user_id, role_id, org_id, expires_at, granted_by)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (user_id, role_id) DO UPDATE
			SET expires_at = EXCLUDED.expires_at, granted_by = EXCLUDED.granted_by
		`, userID, assignment.RoleID, orgID, assignment.ExpiresAt, nullable(actorID)); err != nil {
			return err
		}
	}
	return nil
}

func ensureOwnerRemainsTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, targetID string,
	nextRoles []string,
) error {
	for _, role := range nextRoles {
		if role == "owner" {
			return nil
		}
	}
	var owners int
	if err := tx.QueryRow(ctx, `
		SELECT count(DISTINCT ur.user_id)
		FROM user_roles ur
		JOIN users u ON u.id = ur.user_id
		WHERE ur.org_id = $1 AND ur.role_id = 'owner' AND u.id <> $2
		  AND u.status = 'active'
		  AND (ur.expires_at IS NULL OR ur.expires_at > now())
	`, orgID, targetID).Scan(&owners); err != nil {
		return err
	}
	if owners == 0 {
		return fmt.Errorf("%w: at least one owner must remain", ErrValidation)
	}
	return nil
}

// applyPermissionChangeTx 在审批通过后应用成员角色与数据范围变更。
// operation 不是 role_change 时保持审批原有语义，不做额外写入。
func applyPermissionChangeTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, actorID, approvalID string,
	payload map[string]any,
) error {
	if payload == nil {
		return nil
	}
	operation, _ := payload["operation"].(string)
	if operation != "role_change" {
		return nil
	}
	targetID, _ := payload["targetUserId"].(string)
	if targetID == "" {
		return fmt.Errorf("%w: targetUserId is required", ErrValidation)
	}

	raw, err := json.Marshal(payload["roles"])
	if err != nil {
		return err
	}
	var assignments []domain.RoleAssignment
	if err := json.Unmarshal(raw, &assignments); err != nil {
		return err
	}
	roles := make([]string, 0, len(assignments))
	for _, assignment := range assignments {
		roles = append(roles, assignment.RoleID)
	}
	if err := domain.ValidateTenantRoleAssignment(roles); err != nil {
		return fmt.Errorf("%w: %s", ErrValidation, err)
	}

	var exists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND org_id = $2)
	`, targetID, orgID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrNotFound
	}
	if err := ensureRolesExistTx(ctx, tx, orgID, roles); err != nil {
		return err
	}
	if err := ensureOwnerRemainsTx(ctx, tx, orgID, targetID, roles); err != nil {
		return err
	}

	if displayName, ok := payload["displayName"].(string); ok {
		name := strings.TrimSpace(displayName)
		if name == "" {
			return fmt.Errorf("%w: displayName is invalid", ErrValidation)
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET display_name = $2 WHERE id = $1`, targetID, name); err != nil {
			return err
		}
	}
	if department, ok := payload["department"].(string); ok {
		if _, err := tx.Exec(ctx, `UPDATE users SET department = $2 WHERE id = $1`, targetID, strings.TrimSpace(department)); err != nil {
			return err
		}
	}
	if scope, ok := payload["dataScope"].(string); ok {
		if err := domain.ValidateDataScope(scope); err != nil {
			return fmt.Errorf("%w: %s", ErrValidation, err)
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET data_scope = $2 WHERE id = $1`, targetID, scope); err != nil {
			return err
		}
	}
	if status, ok := payload["status"].(string); ok {
		if status != "active" && status != "disabled" {
			return fmt.Errorf("%w: status must be active or disabled", ErrValidation)
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET status = $2 WHERE id = $1`, targetID, status); err != nil {
			return err
		}
	}

	if _, err := tx.Exec(ctx, `DELETE FROM user_roles WHERE user_id = $1`, targetID); err != nil {
		return err
	}
	if err := replaceUserRolesTx(ctx, tx, orgID, targetID, actorID, assignments); err != nil {
		return err
	}
	return insertAudit(ctx, tx, orgID, actorID, "access.apply", "approval", approvalID, "", "permission-change")
}

// ExpireRoleAssignments 清理到期的临时角色授权，并写入审计。
// 它使用表所有者连接跨租户批处理，与员工调度器一致，不走租户 RLS。
func ExpireRoleAssignments(ctx context.Context, pool *pgxpool.Pool, now time.Time) (int, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin expire roles: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx, `
		SELECT ur.user_id, ur.role_id, ur.org_id
		FROM user_roles ur
		WHERE ur.expires_at IS NOT NULL AND ur.expires_at <= $1
		FOR UPDATE
	`, now)
	if err != nil {
		return 0, fmt.Errorf("select expired roles: %w", err)
	}
	type expired struct {
		userID string
		roleID string
		orgID  string
	}
	items := make([]expired, 0)
	for rows.Next() {
		var item expired
		if err := rows.Scan(&item.userID, &item.roleID, &item.orgID); err != nil {
			rows.Close()
			return 0, err
		}
		items = append(items, item)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, item := range items {
		if _, err := tx.Exec(ctx, `
			DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2
		`, item.userID, item.roleID); err != nil {
			return 0, err
		}
		if err := insertAudit(ctx, tx, item.orgID, "", "access.expire", "user_role",
			item.userID+":"+item.roleID, "", "role-reaper"); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("commit expire roles: %w", err)
	}
	return len(items), nil
}
