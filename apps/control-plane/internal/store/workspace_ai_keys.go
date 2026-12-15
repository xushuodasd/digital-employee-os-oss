package store

import (
	"context"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

// WorkspaceAIKeyStore 管理个人工作区的 AI 访问密钥。令牌只以哈希和密文落库，
// 同名 active 密钥在 org + workspace 内唯一。
type WorkspaceAIKeyStore interface {
	InsertWorkspaceAIKey(ctx context.Context, key domain.WorkspaceAIKey) (domain.WorkspaceAIKey, error)
	FindActiveWorkspaceAIKeyByName(ctx context.Context, orgID, workspaceID, name string) (domain.WorkspaceAIKey, error)
	ListWorkspaceAIKeys(ctx context.Context, orgID, workspaceID string) ([]domain.WorkspaceAIKey, error)
	GetWorkspaceAIKey(ctx context.Context, orgID, workspaceID, keyID string) (domain.WorkspaceAIKey, error)
	RotateWorkspaceAIKeySecret(
		ctx context.Context,
		orgID, workspaceID, keyID, hash, prefix, ciphertext string,
		rotatedAt time.Time,
	) (domain.WorkspaceAIKey, error)
	RevokeWorkspaceAIKey(ctx context.Context, orgID, workspaceID, keyID string) error
	ResolveWorkspaceAIKeyHash(ctx context.Context, hash string) (domain.WorkspaceAIKey, error)
	ConsumeWorkspaceAIKeyTokens(ctx context.Context, keyID string, tokens int64) error
}
