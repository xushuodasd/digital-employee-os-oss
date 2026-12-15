package workspaceai

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

// DefaultKeyName 是个人工作区自动创建并注入容器的默认密钥名称。
const DefaultKeyName = "default"

// ErrNotPersonal 表示工作区 AI 密钥只允许挂在个人工作区上。
var ErrNotPersonal = errors.New("workspace AI keys require a personal workspace")

// KeyStore 是 Service 使用的存储方法子集，测试可用假实现替换。
type KeyStore interface {
	InsertWorkspaceAIKey(ctx context.Context, key domain.WorkspaceAIKey) (domain.WorkspaceAIKey, error)
	FindActiveWorkspaceAIKeyByName(ctx context.Context, orgID, workspaceID, name string) (domain.WorkspaceAIKey, error)
	ListWorkspaceAIKeys(ctx context.Context, orgID, workspaceID string) ([]domain.WorkspaceAIKey, error)
	RotateWorkspaceAIKeySecret(
		ctx context.Context,
		orgID, workspaceID, keyID, hash, prefix, ciphertext string,
		rotatedAt time.Time,
	) (domain.WorkspaceAIKey, error)
	RevokeWorkspaceAIKey(ctx context.Context, orgID, workspaceID, keyID string) error
	ResolveWorkspaceAIKeyHash(ctx context.Context, hash string) (domain.WorkspaceAIKey, error)
	ConsumeWorkspaceAIKeyTokens(ctx context.Context, keyID string, tokens int64) error
}

// WorkspaceLookup 用于确认密钥只属于个人工作区并取回 OwnerUserID。
type WorkspaceLookup interface {
	GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error)
}

// Service 管理工作区 AI 密钥生命周期。令牌原文只在创建、轮换和默认密钥注入时出现，
// 数据库仅保存哈希和 AES-256-GCM 密文。
type Service struct {
	keys       KeyStore
	workspaces WorkspaceLookup
	sealer     *Sealer
}

// NewService 构造密钥服务。keys 与 workspaces 通常由 *store.Postgres 实现。
func NewService(keys KeyStore, workspaces WorkspaceLookup, sealer *Sealer) *Service {
	return &Service{keys: keys, workspaces: workspaces, sealer: sealer}
}

func (s *Service) personalWorkspace(
	ctx context.Context,
	orgID, workspaceID string,
) (domain.Workspace, error) {
	workspace, err := s.workspaces.GetWorkspace(ctx, orgID, workspaceID)
	if err != nil {
		return domain.Workspace{}, fmt.Errorf("load workspace for AI key: %w", err)
	}
	if workspace.Kind != domain.WorkspaceKindPersonal || workspace.OwnerUserID == "" {
		return domain.Workspace{}, ErrNotPersonal
	}
	return workspace, nil
}

// sealNewToken 生成新令牌并封存其原文；哈希与前缀用于落库。
func (s *Service) sealNewToken() (plaintext, hash, prefix, ciphertext string, err error) {
	plaintext, hash, prefix, err = GenerateToken()
	if err != nil {
		return "", "", "", "", err
	}
	ciphertext, err = s.sealer.Seal(plaintext)
	if err != nil {
		return "", "", "", "", err
	}
	return plaintext, hash, prefix, ciphertext, nil
}

func (s *Service) openKeySecret(key domain.WorkspaceAIKey) (string, error) {
	plaintext, err := s.sealer.Open(key.SecretCiphertext)
	if err != nil {
		return "", fmt.Errorf("open workspace AI key %q secret: %w", key.ID, err)
	}
	return plaintext, nil
}

// EnsureDefault 返回个人工作区 default 密钥的令牌原文，不存在时创建。
// 原文仅用于注入容器；重复调用返回同一令牌。
func (s *Service) EnsureDefault(ctx context.Context, orgID, workspaceID string) (string, error) {
	workspace, err := s.personalWorkspace(ctx, orgID, workspaceID)
	if err != nil {
		return "", err
	}

	existing, err := s.keys.FindActiveWorkspaceAIKeyByName(ctx, orgID, workspaceID, DefaultKeyName)
	if err == nil {
		return s.openKeySecret(existing)
	}
	if !errors.Is(err, store.ErrNotFound) {
		return "", fmt.Errorf("find default workspace AI key: %w", err)
	}

	plaintext, hash, prefix, ciphertext, err := s.sealNewToken()
	if err != nil {
		return "", fmt.Errorf("generate default workspace AI key: %w", err)
	}
	_, err = s.keys.InsertWorkspaceAIKey(ctx, domain.WorkspaceAIKey{
		OrgID:            orgID,
		UserID:           workspace.OwnerUserID,
		WorkspaceID:      workspaceID,
		Name:             DefaultKeyName,
		Prefix:           prefix,
		TokenHash:        hash,
		SecretCiphertext: ciphertext,
	})
	if err == nil {
		return plaintext, nil
	}
	if !errors.Is(err, store.ErrConflict) {
		return "", fmt.Errorf("insert default workspace AI key: %w", err)
	}

	// 并发创建时以先落库的密钥为准。
	existing, err = s.keys.FindActiveWorkspaceAIKeyByName(ctx, orgID, workspaceID, DefaultKeyName)
	if err != nil {
		return "", fmt.Errorf("reload default workspace AI key: %w", err)
	}
	return s.openKeySecret(existing)
}

// Create 为个人工作区创建命名密钥，返回密钥元数据与只展示一次的令牌原文。
func (s *Service) Create(
	ctx context.Context,
	orgID, workspaceID, name string,
	allowedModels []string,
	monthlyTokenLimit int64,
	expiresAt *time.Time,
) (domain.WorkspaceAIKey, string, error) {
	if monthlyTokenLimit < 0 {
		return domain.WorkspaceAIKey{}, "", fmt.Errorf("create workspace AI key: %w", store.ErrValidation)
	}
	workspace, err := s.personalWorkspace(ctx, orgID, workspaceID)
	if err != nil {
		return domain.WorkspaceAIKey{}, "", err
	}

	// 有限额的密钥立即开启第一个一个月配额窗口（与 SQL 的 interval '1 month' 一致）；
	// 默认密钥无限制，保持 nil。
	var quotaResetAt *time.Time
	if monthlyTokenLimit > 0 {
		reset := time.Now().UTC().AddDate(0, 1, 0)
		quotaResetAt = &reset
	}

	plaintext, hash, prefix, ciphertext, err := s.sealNewToken()
	if err != nil {
		return domain.WorkspaceAIKey{}, "", fmt.Errorf("generate workspace AI key: %w", err)
	}
	key, err := s.keys.InsertWorkspaceAIKey(ctx, domain.WorkspaceAIKey{
		OrgID:             orgID,
		UserID:            workspace.OwnerUserID,
		WorkspaceID:       workspaceID,
		Name:              name,
		Prefix:            prefix,
		TokenHash:         hash,
		SecretCiphertext:  ciphertext,
		AllowedModels:     allowedModels,
		MonthlyTokenLimit: monthlyTokenLimit,
		QuotaResetAt:      quotaResetAt,
		ExpiresAt:         expiresAt,
	})
	if err != nil {
		return domain.WorkspaceAIKey{}, "", fmt.Errorf("create workspace AI key: %w", err)
	}
	return key, plaintext, nil
}

// Rotate 为已有密钥签发新令牌，旧哈希随即失效；新原文只返回一次。
func (s *Service) Rotate(
	ctx context.Context,
	orgID, workspaceID, keyID string,
) (domain.WorkspaceAIKey, string, error) {
	if _, err := s.personalWorkspace(ctx, orgID, workspaceID); err != nil {
		return domain.WorkspaceAIKey{}, "", err
	}

	plaintext, hash, prefix, ciphertext, err := s.sealNewToken()
	if err != nil {
		return domain.WorkspaceAIKey{}, "", fmt.Errorf("generate rotated workspace AI key: %w", err)
	}
	key, err := s.keys.RotateWorkspaceAIKeySecret(
		ctx, orgID, workspaceID, keyID, hash, prefix, ciphertext, time.Now().UTC(),
	)
	if err != nil {
		return domain.WorkspaceAIKey{}, "", fmt.Errorf("rotate workspace AI key: %w", err)
	}
	return key, plaintext, nil
}

// List 返回工作区全部密钥元数据，不含令牌原文或密文。
func (s *Service) List(ctx context.Context, orgID, workspaceID string) ([]domain.WorkspaceAIKey, error) {
	return s.keys.ListWorkspaceAIKeys(ctx, orgID, workspaceID)
}

// Revoke 吊销密钥；吊销后的哈希不再可解析。
func (s *Service) Revoke(ctx context.Context, orgID, workspaceID, keyID string) error {
	return s.keys.RevokeWorkspaceAIKey(ctx, orgID, workspaceID, keyID)
}

// Resolve 只按令牌哈希解析，不判断状态或过期时间；这些检查由代理完成。
func (s *Service) Resolve(ctx context.Context, tokenHash string) (domain.WorkspaceAIKey, error) {
	return s.keys.ResolveWorkspaceAIKeyHash(ctx, tokenHash)
}

// Consume 累加密钥令牌用量并返回配额错误。
func (s *Service) Consume(ctx context.Context, keyID string, tokens int64) error {
	return s.keys.ConsumeWorkspaceAIKeyTokens(ctx, keyID, tokens)
}
