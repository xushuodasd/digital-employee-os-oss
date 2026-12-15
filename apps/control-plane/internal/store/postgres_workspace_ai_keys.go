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
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const workspaceAIKeyColumns = `id, org_id, user_id, workspace_id, name, prefix, token_hash,
	secret_ciphertext, status, allowed_models, monthly_token_limit, tokens_used,
	quota_reset_at, expires_at, last_used_at, created_at, rotated_at`

// scanWorkspaceAIKey 扫描完整行。令牌哈希只在存储内部用于索引，读取结果统一清空。
func scanWorkspaceAIKey(row pgx.Row) (domain.WorkspaceAIKey, error) {
	var item domain.WorkspaceAIKey
	var allowedModels []byte
	err := row.Scan(
		&item.ID,
		&item.OrgID,
		&item.UserID,
		&item.WorkspaceID,
		&item.Name,
		&item.Prefix,
		&item.TokenHash,
		&item.SecretCiphertext,
		&item.Status,
		&allowedModels,
		&item.MonthlyTokenLimit,
		&item.TokensUsed,
		&item.QuotaResetAt,
		&item.ExpiresAt,
		&item.LastUsedAt,
		&item.CreatedAt,
		&item.RotatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkspaceAIKey{}, err
	}
	if len(allowedModels) > 0 {
		if err := json.Unmarshal(allowedModels, &item.AllowedModels); err != nil {
			return domain.WorkspaceAIKey{}, fmt.Errorf("decode workspace AI key allowed models: %w", err)
		}
	}
	if item.AllowedModels == nil {
		item.AllowedModels = []string{}
	}
	item.TokenHash = ""
	return item, nil
}

func normalizeWorkspaceAIKey(key domain.WorkspaceAIKey) (domain.WorkspaceAIKey, error) {
	key.Name = strings.TrimSpace(key.Name)
	if key.OrgID == "" || key.UserID == "" || key.WorkspaceID == "" ||
		key.Name == "" || key.TokenHash == "" || key.Prefix == "" || key.SecretCiphertext == "" {
		return domain.WorkspaceAIKey{}, ErrValidation
	}
	if key.ID == "" {
		key.ID = uuid.NewString()
	}
	if key.Status == "" {
		key.Status = workspaceAIKeyStatusActive
	}
	now := time.Now().UTC()
	if key.CreatedAt.IsZero() {
		key.CreatedAt = now
	}
	if key.RotatedAt.IsZero() {
		key.RotatedAt = key.CreatedAt
	}
	if key.AllowedModels == nil {
		key.AllowedModels = []string{}
	} else {
		key.AllowedModels = append([]string(nil), key.AllowedModels...)
	}
	return key, nil
}

func (p *Postgres) InsertWorkspaceAIKey(
	ctx context.Context,
	key domain.WorkspaceAIKey,
) (domain.WorkspaceAIKey, error) {
	key, err := normalizeWorkspaceAIKey(key)
	if err != nil {
		return domain.WorkspaceAIKey{}, err
	}
	allowedModels, err := json.Marshal(key.AllowedModels)
	if err != nil {
		return domain.WorkspaceAIKey{}, ErrValidation
	}

	var item domain.WorkspaceAIKey
	err = db.WithTenant(ctx, p.pool, key.OrgID, func(tx pgx.Tx) error {
		var scanErr error
		item, scanErr = scanWorkspaceAIKey(tx.QueryRow(ctx, `
			INSERT INTO workspace_ai_keys (
				id, org_id, user_id, workspace_id, name, prefix, token_hash, secret_ciphertext,
				status, allowed_models, monthly_token_limit, tokens_used, quota_reset_at,
				expires_at, last_used_at, created_at, rotated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7, $8,
				$9, $10::jsonb, $11, $12, $13,
				$14, $15, $16, $17
			)
			ON CONFLICT DO NOTHING
			RETURNING `+workspaceAIKeyColumns,
			key.ID, key.OrgID, key.UserID, key.WorkspaceID, key.Name, key.Prefix,
			key.TokenHash, key.SecretCiphertext, key.Status, string(allowedModels),
			key.MonthlyTokenLimit, key.TokensUsed, key.QuotaResetAt,
			key.ExpiresAt, key.LastUsedAt, key.CreatedAt, key.RotatedAt,
		))
		if scanErr == nil {
			return nil
		}
		if errors.Is(scanErr, ErrNotFound) {
			// 同名 active 密钥或重复令牌哈希都会走到这里；重新确认后统一按冲突处理。
			var conflict bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM workspace_ai_keys
					WHERE org_id = $1 AND workspace_id = $2 AND name = $3 AND status = 'active'
				) OR EXISTS (
					SELECT 1 FROM workspace_ai_keys WHERE token_hash = $4
				)
			`, key.OrgID, key.WorkspaceID, key.Name, key.TokenHash).Scan(&conflict); err != nil {
				return err
			}
			return ErrConflict
		}
		if isUniqueViolation(scanErr) {
			return ErrConflict
		}
		return scanErr
	})
	if errors.Is(err, ErrConflict) {
		return domain.WorkspaceAIKey{}, ErrConflict
	}
	if err != nil {
		return domain.WorkspaceAIKey{}, fmt.Errorf("insert workspace AI key: %w", err)
	}
	return item, nil
}

func (p *Postgres) FindActiveWorkspaceAIKeyByName(
	ctx context.Context,
	orgID, workspaceID, name string,
) (domain.WorkspaceAIKey, error) {
	var item domain.WorkspaceAIKey
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var scanErr error
		item, scanErr = scanWorkspaceAIKey(tx.QueryRow(ctx, `
			SELECT `+workspaceAIKeyColumns+`
			FROM workspace_ai_keys
			WHERE org_id = $1 AND workspace_id = $2 AND name = $3 AND status = 'active'
			ORDER BY created_at DESC, id DESC
			LIMIT 1
		`, orgID, workspaceID, name))
		return scanErr
	})
	if errors.Is(err, ErrNotFound) {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkspaceAIKey{}, fmt.Errorf("find active workspace AI key: %w", err)
	}
	return item, nil
}

func (p *Postgres) ListWorkspaceAIKeys(
	ctx context.Context,
	orgID, workspaceID string,
) ([]domain.WorkspaceAIKey, error) {
	items := make([]domain.WorkspaceAIKey, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+workspaceAIKeyColumns+`
			FROM workspace_ai_keys
			WHERE org_id = $1 AND workspace_id = $2
			ORDER BY created_at DESC, id DESC
		`, orgID, workspaceID)
		if err != nil {
			return fmt.Errorf("list workspace AI keys: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanWorkspaceAIKey(rows)
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return items, nil
}

func (p *Postgres) GetWorkspaceAIKey(
	ctx context.Context,
	orgID, workspaceID, keyID string,
) (domain.WorkspaceAIKey, error) {
	var item domain.WorkspaceAIKey
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var scanErr error
		item, scanErr = scanWorkspaceAIKey(tx.QueryRow(ctx, `
			SELECT `+workspaceAIKeyColumns+`
			FROM workspace_ai_keys
			WHERE org_id = $1 AND workspace_id = $2 AND id = $3
		`, orgID, workspaceID, keyID))
		return scanErr
	})
	if errors.Is(err, ErrNotFound) {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkspaceAIKey{}, fmt.Errorf("get workspace AI key: %w", err)
	}
	return item, nil
}

func (p *Postgres) RotateWorkspaceAIKeySecret(
	ctx context.Context,
	orgID, workspaceID, keyID, hash, prefix, ciphertext string,
	rotatedAt time.Time,
) (domain.WorkspaceAIKey, error) {
	if hash == "" || prefix == "" || ciphertext == "" {
		return domain.WorkspaceAIKey{}, ErrValidation
	}
	if rotatedAt.IsZero() {
		rotatedAt = time.Now().UTC()
	}

	var item domain.WorkspaceAIKey
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var scanErr error
		item, scanErr = scanWorkspaceAIKey(tx.QueryRow(ctx, `
			UPDATE workspace_ai_keys
			SET token_hash = $4,
			    prefix = $5,
			    secret_ciphertext = $6,
			    rotated_at = $7
			WHERE org_id = $1 AND workspace_id = $2 AND id = $3 AND status = 'active'
			  AND (expires_at IS NULL OR expires_at > now())
			RETURNING `+workspaceAIKeyColumns,
			orgID, workspaceID, keyID, hash, prefix, ciphertext, rotatedAt,
		))
		if isUniqueViolation(scanErr) {
			return ErrConflict
		}
		return scanErr
	})
	if errors.Is(err, ErrNotFound) {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	if errors.Is(err, ErrConflict) {
		return domain.WorkspaceAIKey{}, ErrConflict
	}
	if err != nil {
		return domain.WorkspaceAIKey{}, fmt.Errorf("rotate workspace AI key: %w", err)
	}
	return item, nil
}

func (p *Postgres) RevokeWorkspaceAIKey(
	ctx context.Context,
	orgID, workspaceID, keyID string,
) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE workspace_ai_keys
			SET status = 'revoked'
			WHERE org_id = $1 AND workspace_id = $2 AND id = $3
		`, orgID, workspaceID, keyID)
		if err != nil {
			return fmt.Errorf("revoke workspace AI key: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return nil
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	return nil
}

// ResolveWorkspaceAIKeyHash 在租户上下文之外执行：令牌鉴权发生在拿到 org_id 之前，
// 因此使用 SECURITY DEFINER 函数。函数同时更新 last_used_at，但不返回密文。
func (p *Postgres) ResolveWorkspaceAIKeyHash(
	ctx context.Context,
	hash string,
) (domain.WorkspaceAIKey, error) {
	var item domain.WorkspaceAIKey
	var allowedModels []byte
	err := p.pool.QueryRow(ctx, `
		SELECT id, org_id, user_id, workspace_id, name, prefix, status, allowed_models,
		       monthly_token_limit, tokens_used, quota_reset_at, expires_at, last_used_at,
		       created_at, rotated_at
		FROM deos_resolve_workspace_ai_key($1)
	`, hash).Scan(
		&item.ID,
		&item.OrgID,
		&item.UserID,
		&item.WorkspaceID,
		&item.Name,
		&item.Prefix,
		&item.Status,
		&allowedModels,
		&item.MonthlyTokenLimit,
		&item.TokensUsed,
		&item.QuotaResetAt,
		&item.ExpiresAt,
		&item.LastUsedAt,
		&item.CreatedAt,
		&item.RotatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkspaceAIKey{}, fmt.Errorf("resolve workspace AI key: %w", err)
	}
	if len(allowedModels) > 0 {
		if err := json.Unmarshal(allowedModels, &item.AllowedModels); err != nil {
			return domain.WorkspaceAIKey{}, fmt.Errorf("decode resolved workspace AI key allowed models: %w", err)
		}
	}
	if item.AllowedModels == nil {
		item.AllowedModels = []string{}
	}
	// 吊销的密钥按设计返回 ErrNotFound；其余状态交由服务层判断。
	if item.Status == "revoked" {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	return item, nil
}

// ConsumeWorkspaceAIKeyTokens 通过 SECURITY DEFINER 函数原子完成配额重置、用量累加
// 与 last_used_at 更新；调用方只有 key_id，没有租户上下文。
func (p *Postgres) ConsumeWorkspaceAIKeyTokens(
	ctx context.Context,
	keyID string,
	tokens int64,
) error {
	if tokens < 0 {
		return ErrValidation
	}
	var status string
	err := p.pool.QueryRow(ctx, `
		SELECT deos_consume_workspace_ai_key($1, $2)
	`, keyID, tokens).Scan(&status)
	if err != nil {
		return fmt.Errorf("consume workspace AI key tokens: %w", err)
	}
	switch status {
	case "ok":
		return nil
	case "quota_exceeded":
		return ErrQuotaExceeded
	case "not_found":
		return ErrNotFound
	case "invalid":
		return ErrValidation
	default:
		return fmt.Errorf("consume workspace AI key tokens: unexpected status %q", status)
	}
}
