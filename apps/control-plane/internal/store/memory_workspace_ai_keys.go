package store

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

const workspaceAIKeyStatusActive = "active"

func cloneWorkspaceAIKey(key domain.WorkspaceAIKey) domain.WorkspaceAIKey {
	cloned := key
	// 哈希只在存储内部用于索引，不随读取结果外泄。
	cloned.TokenHash = ""
	cloned.AllowedModels = append([]string(nil), key.AllowedModels...)
	if key.QuotaResetAt != nil {
		value := *key.QuotaResetAt
		cloned.QuotaResetAt = &value
	}
	if key.ExpiresAt != nil {
		value := *key.ExpiresAt
		cloned.ExpiresAt = &value
	}
	if key.LastUsedAt != nil {
		value := *key.LastUsedAt
		cloned.LastUsedAt = &value
	}
	return cloned
}

func (m *Memory) InsertWorkspaceAIKey(
	_ context.Context,
	key domain.WorkspaceAIKey,
) (domain.WorkspaceAIKey, error) {
	key.Name = strings.TrimSpace(key.Name)
	if key.OrgID == "" || key.UserID == "" || key.WorkspaceID == "" ||
		key.Name == "" || key.TokenHash == "" || key.Prefix == "" || key.SecretCiphertext == "" {
		return domain.WorkspaceAIKey{}, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	for _, existing := range m.workspaceAIKeys {
		if existing.OrgID == key.OrgID && existing.WorkspaceID == key.WorkspaceID &&
			existing.Name == key.Name && existing.Status == workspaceAIKeyStatusActive {
			return domain.WorkspaceAIKey{}, ErrConflict
		}
	}
	if existingID, ok := m.workspaceAIKeyHashes[key.TokenHash]; ok {
		if _, found := m.workspaceAIKeys[existingID]; found {
			return domain.WorkspaceAIKey{}, ErrConflict
		}
	}

	now := time.Now().UTC()
	if key.ID == "" {
		key.ID = uuid.NewString()
	}
	if key.Status == "" {
		key.Status = workspaceAIKeyStatusActive
	}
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

	m.workspaceAIKeys[key.ID] = key
	m.workspaceAIKeyHashes[key.TokenHash] = key.ID
	return cloneWorkspaceAIKey(key), nil
}

func (m *Memory) FindActiveWorkspaceAIKeyByName(
	_ context.Context,
	orgID, workspaceID, name string,
) (domain.WorkspaceAIKey, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	for _, key := range m.workspaceAIKeys {
		if key.OrgID == orgID && key.WorkspaceID == workspaceID &&
			key.Name == name && key.Status == workspaceAIKeyStatusActive {
			return cloneWorkspaceAIKey(key), nil
		}
	}
	return domain.WorkspaceAIKey{}, ErrNotFound
}

func (m *Memory) ListWorkspaceAIKeys(
	_ context.Context,
	orgID, workspaceID string,
) ([]domain.WorkspaceAIKey, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.WorkspaceAIKey, 0)
	for _, key := range m.workspaceAIKeys {
		if key.OrgID != orgID || key.WorkspaceID != workspaceID {
			continue
		}
		items = append(items, cloneWorkspaceAIKey(key))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].ID > items[j].ID
		}
		return items[i].CreatedAt.After(items[j].CreatedAt)
	})
	return items, nil
}

func (m *Memory) GetWorkspaceAIKey(
	_ context.Context,
	orgID, workspaceID, keyID string,
) (domain.WorkspaceAIKey, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	key, ok := m.workspaceAIKeys[keyID]
	if !ok || key.OrgID != orgID || key.WorkspaceID != workspaceID {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	return cloneWorkspaceAIKey(key), nil
}

func (m *Memory) RotateWorkspaceAIKeySecret(
	_ context.Context,
	orgID, workspaceID, keyID, hash, prefix, ciphertext string,
	rotatedAt time.Time,
) (domain.WorkspaceAIKey, error) {
	if hash == "" || prefix == "" || ciphertext == "" {
		return domain.WorkspaceAIKey{}, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key, ok := m.workspaceAIKeys[keyID]
	if !ok || key.OrgID != orgID || key.WorkspaceID != workspaceID {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	// 已吊销的密钥不再签发新令牌；与 Postgres 的 status = 'active' 条件一致。
	if key.Status != "active" {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	// 已过期的密钥即使仍是 active 也不能轮换：代理会立即拒绝新令牌。
	if key.ExpiresAt != nil && !key.ExpiresAt.After(time.Now().UTC()) {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	if existingID, exists := m.workspaceAIKeyHashes[hash]; exists && existingID != keyID {
		return domain.WorkspaceAIKey{}, ErrConflict
	}

	for existingHash, existingID := range m.workspaceAIKeyHashes {
		if existingID == keyID {
			delete(m.workspaceAIKeyHashes, existingHash)
		}
	}
	if rotatedAt.IsZero() {
		rotatedAt = time.Now().UTC()
	}
	key.TokenHash = hash
	key.Prefix = prefix
	key.SecretCiphertext = ciphertext
	key.RotatedAt = rotatedAt.UTC()

	m.workspaceAIKeys[keyID] = key
	m.workspaceAIKeyHashes[hash] = keyID
	return cloneWorkspaceAIKey(key), nil
}

func (m *Memory) RevokeWorkspaceAIKey(
	_ context.Context,
	orgID, workspaceID, keyID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	key, ok := m.workspaceAIKeys[keyID]
	if !ok || key.OrgID != orgID || key.WorkspaceID != workspaceID {
		return ErrNotFound
	}
	if key.Status != "revoked" {
		key.Status = "revoked"
		m.workspaceAIKeys[keyID] = key
	}
	return nil
}

// ResolveWorkspaceAIKeyHash 按哈希解析令牌并在内存中更新 last_used_at。
// 吊销的密钥按设计返回 ErrNotFound；其余状态交由服务层判断。
func (m *Memory) ResolveWorkspaceAIKeyHash(
	_ context.Context,
	hash string,
) (domain.WorkspaceAIKey, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	keyID, ok := m.workspaceAIKeyHashes[hash]
	if !ok {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	key, ok := m.workspaceAIKeys[keyID]
	if !ok || key.TokenHash != hash || key.Status == "revoked" {
		return domain.WorkspaceAIKey{}, ErrNotFound
	}
	now := time.Now().UTC()
	key.LastUsedAt = &now
	m.workspaceAIKeys[keyID] = key
	return cloneWorkspaceAIKey(key), nil
}

// ConsumeWorkspaceAIKeyTokens 累加令牌用量。MonthlyTokenLimit 为 0 表示不限。
// 与 0069 的函数保持一致：窗口到期先归零，且即使本次会超限也照常累加，
// 这样用量不会卡在限额以下，代理才能判定配额已耗尽。
func (m *Memory) ConsumeWorkspaceAIKeyTokens(
	_ context.Context,
	keyID string,
	tokens int64,
) error {
	if tokens < 0 {
		return ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key, ok := m.workspaceAIKeys[keyID]
	if !ok {
		return ErrNotFound
	}
	now := time.Now().UTC()
	if key.QuotaResetAt != nil && !key.QuotaResetAt.After(now) {
		key.TokensUsed = 0
		next := key.QuotaResetAt.AddDate(0, 1, 0)
		for !next.After(now) {
			next = next.AddDate(0, 1, 0)
		}
		key.QuotaResetAt = &next
	}
	key.TokensUsed += tokens
	m.workspaceAIKeys[keyID] = key
	if key.MonthlyTokenLimit > 0 && key.TokensUsed > key.MonthlyTokenLimit {
		return ErrQuotaExceeded
	}
	return nil
}
