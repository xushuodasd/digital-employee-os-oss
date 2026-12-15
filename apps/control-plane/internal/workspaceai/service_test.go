package workspaceai

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

// fakeWorkspaceLookup 是 WorkspaceLookup 的最小测试实现。
type fakeWorkspaceLookup struct {
	workspaces map[string]domain.Workspace
}

func (f *fakeWorkspaceLookup) GetWorkspace(
	_ context.Context,
	orgID, workspaceID string,
) (domain.Workspace, error) {
	workspace, ok := f.workspaces[orgID+"/"+workspaceID]
	if !ok {
		return domain.Workspace{}, store.ErrNotFound
	}
	return workspace, nil
}

// fakeKeyStore 在内存中实现 KeyStore，语义与 store.Memory 保持一致：
// 同名 active 冲突、轮换替换哈希索引、吊销后哈希解析返回 ErrNotFound。
type fakeKeyStore struct {
	mu     sync.Mutex
	keys   map[string]domain.WorkspaceAIKey
	byHash map[string]string
}

func newFakeKeyStore() *fakeKeyStore {
	return &fakeKeyStore{
		keys:   make(map[string]domain.WorkspaceAIKey),
		byHash: make(map[string]string),
	}
}

func (f *fakeKeyStore) InsertWorkspaceAIKey(
	_ context.Context,
	key domain.WorkspaceAIKey,
) (domain.WorkspaceAIKey, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	for _, existing := range f.keys {
		if existing.OrgID == key.OrgID && existing.WorkspaceID == key.WorkspaceID &&
			existing.Name == key.Name && existing.Status == "active" {
			return domain.WorkspaceAIKey{}, store.ErrConflict
		}
	}
	if key.ID == "" {
		key.ID = fmt.Sprintf("key-%d", len(f.keys)+1)
	}
	if key.Status == "" {
		key.Status = "active"
	}
	if key.CreatedAt.IsZero() {
		key.CreatedAt = time.Now().UTC()
	}
	if key.RotatedAt.IsZero() {
		key.RotatedAt = key.CreatedAt
	}
	f.keys[key.ID] = key
	f.byHash[key.TokenHash] = key.ID
	return key, nil
}

func (f *fakeKeyStore) FindActiveWorkspaceAIKeyByName(
	_ context.Context,
	orgID, workspaceID, name string,
) (domain.WorkspaceAIKey, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	for _, key := range f.keys {
		if key.OrgID == orgID && key.WorkspaceID == workspaceID &&
			key.Name == name && key.Status == "active" {
			return key, nil
		}
	}
	return domain.WorkspaceAIKey{}, store.ErrNotFound
}

func (f *fakeKeyStore) ListWorkspaceAIKeys(
	_ context.Context,
	orgID, workspaceID string,
) ([]domain.WorkspaceAIKey, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	items := make([]domain.WorkspaceAIKey, 0)
	for _, key := range f.keys {
		if key.OrgID == orgID && key.WorkspaceID == workspaceID {
			items = append(items, key)
		}
	}
	return items, nil
}

func (f *fakeKeyStore) RotateWorkspaceAIKeySecret(
	_ context.Context,
	orgID, workspaceID, keyID, hash, prefix, ciphertext string,
	rotatedAt time.Time,
) (domain.WorkspaceAIKey, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	key, ok := f.keys[keyID]
	if !ok || key.OrgID != orgID || key.WorkspaceID != workspaceID {
		return domain.WorkspaceAIKey{}, store.ErrNotFound
	}
	if key.Status != "active" {
		return domain.WorkspaceAIKey{}, store.ErrNotFound
	}
	for existingHash, existingID := range f.byHash {
		if existingID == keyID {
			delete(f.byHash, existingHash)
		}
	}
	key.TokenHash = hash
	key.Prefix = prefix
	key.SecretCiphertext = ciphertext
	key.RotatedAt = rotatedAt.UTC()
	f.keys[keyID] = key
	f.byHash[hash] = keyID
	return key, nil
}

func (f *fakeKeyStore) RevokeWorkspaceAIKey(
	_ context.Context,
	orgID, workspaceID, keyID string,
) error {
	f.mu.Lock()
	defer f.mu.Unlock()

	key, ok := f.keys[keyID]
	if !ok || key.OrgID != orgID || key.WorkspaceID != workspaceID {
		return store.ErrNotFound
	}
	key.Status = "revoked"
	f.keys[keyID] = key
	return nil
}

func (f *fakeKeyStore) ResolveWorkspaceAIKeyHash(
	_ context.Context,
	hash string,
) (domain.WorkspaceAIKey, error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	keyID, ok := f.byHash[hash]
	if !ok {
		return domain.WorkspaceAIKey{}, store.ErrNotFound
	}
	key, ok := f.keys[keyID]
	if !ok || key.Status == "revoked" {
		return domain.WorkspaceAIKey{}, store.ErrNotFound
	}
	return key, nil
}

func (f *fakeKeyStore) ConsumeWorkspaceAIKeyTokens(
	_ context.Context,
	keyID string,
	tokens int64,
) error {
	f.mu.Lock()
	defer f.mu.Unlock()

	key, ok := f.keys[keyID]
	if !ok {
		return store.ErrNotFound
	}
	key.TokensUsed += tokens
	f.keys[keyID] = key
	return nil
}

func newTestService(t *testing.T, workspaces map[string]domain.Workspace) (*Service, *fakeKeyStore, *Sealer) {
	t.Helper()
	sealer, err := NewSealer(testMasterKey())
	if err != nil {
		t.Fatalf("NewSealer() error = %v", err)
	}
	keys := newFakeKeyStore()
	return NewService(keys, &fakeWorkspaceLookup{workspaces: workspaces}, sealer), keys, sealer
}

func personalWorkspaceFixture() map[string]domain.Workspace {
	return map[string]domain.Workspace{
		"org-1/ws-personal": {
			ID:          "ws-personal",
			OrgID:       "org-1",
			Kind:        domain.WorkspaceKindPersonal,
			OwnerUserID: "user-1",
		},
		"org-1/ws-team": {
			ID:    "ws-team",
			OrgID: "org-1",
			Kind:  domain.WorkspaceKindTeam,
		},
	}
}

func TestServiceEnsureDefaultCreatesAndReusesPersonalKey(t *testing.T) {
	ctx := context.Background()
	service, keys, sealer := newTestService(t, personalWorkspaceFixture())

	plaintext, err := service.EnsureDefault(ctx, "org-1", "ws-personal")
	if err != nil {
		t.Fatalf("EnsureDefault() error = %v", err)
	}
	if !strings.HasPrefix(plaintext, TokenPrefix) {
		t.Fatalf("EnsureDefault() plaintext = %q, want %s prefix", plaintext, TokenPrefix)
	}

	keys.mu.Lock()
	stored := keys.keys[keys.byHash[HashToken(plaintext)]]
	keyCount := len(keys.keys)
	keys.mu.Unlock()

	if stored.Name != DefaultKeyName {
		t.Fatalf("stored key name = %q, want %q", stored.Name, DefaultKeyName)
	}
	if stored.UserID != "user-1" || stored.WorkspaceID != "ws-personal" {
		t.Fatalf("stored key owner = %q/%q, want user-1/ws-personal", stored.UserID, stored.WorkspaceID)
	}
	if stored.Status != "active" {
		t.Fatalf("stored key status = %q, want active", stored.Status)
	}
	if stored.QuotaResetAt != nil {
		t.Fatalf("unlimited default key must not open a quota window: %+v", stored.QuotaResetAt)
	}
	if stored.SecretCiphertext == "" || stored.SecretCiphertext == plaintext {
		t.Fatalf("stored ciphertext must be present and differ from plaintext")
	}
	opened, err := sealer.Open(stored.SecretCiphertext)
	if err != nil {
		t.Fatalf("Open(stored ciphertext) error = %v", err)
	}
	if opened != plaintext {
		t.Fatalf("Open(stored ciphertext) = %q, want %q", opened, plaintext)
	}
	if keyCount != 1 {
		t.Fatalf("stored key count = %d, want 1", keyCount)
	}

	again, err := service.EnsureDefault(ctx, "org-1", "ws-personal")
	if err != nil {
		t.Fatalf("second EnsureDefault() error = %v", err)
	}
	if again != plaintext {
		t.Fatalf("second EnsureDefault() = %q, want %q", again, plaintext)
	}

	keys.mu.Lock()
	keyCount = len(keys.keys)
	keys.mu.Unlock()
	if keyCount != 1 {
		t.Fatalf("key count after second EnsureDefault = %d, want 1", keyCount)
	}

	resolved, err := service.Resolve(ctx, HashToken(plaintext))
	if err != nil {
		t.Fatalf("Resolve() error = %v", err)
	}
	if resolved.Name != DefaultKeyName || resolved.UserID != "user-1" {
		t.Fatalf("Resolve() = %+v, want default key for user-1", resolved)
	}
}

func TestServiceEnsureDefaultRejectsTeamWorkspace(t *testing.T) {
	ctx := context.Background()
	service, keys, _ := newTestService(t, personalWorkspaceFixture())

	_, err := service.EnsureDefault(ctx, "org-1", "ws-team")
	if !errors.Is(err, ErrNotPersonal) {
		t.Fatalf("EnsureDefault(team) error = %v, want ErrNotPersonal", err)
	}

	keys.mu.Lock()
	keyCount := len(keys.keys)
	keys.mu.Unlock()
	if keyCount != 0 {
		t.Fatalf("key count after team EnsureDefault = %d, want 0", keyCount)
	}
}

func TestServiceCreateReturnsPlaintextOnce(t *testing.T) {
	ctx := context.Background()
	service, _, sealer := newTestService(t, personalWorkspaceFixture())

	expiresAt := time.Now().UTC().Add(time.Hour)
	key, plaintext, err := service.Create(
		ctx, "org-1", "ws-personal", "ci", []string{"gpt-4o"}, 1000, &expiresAt,
	)
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if !strings.HasPrefix(plaintext, TokenPrefix) {
		t.Fatalf("Create() plaintext = %q, want %s prefix", plaintext, TokenPrefix)
	}
	if key.ID == "" || key.Name != "ci" || key.UserID != "user-1" {
		t.Fatalf("Create() key = %+v, want named key for user-1", key)
	}
	if key.Prefix != TokenPrefixOf(plaintext) {
		t.Fatalf("Create() prefix = %q, want %q", key.Prefix, TokenPrefixOf(plaintext))
	}
	if key.MonthlyTokenLimit != 1000 || key.ExpiresAt == nil || !key.ExpiresAt.Equal(expiresAt) {
		t.Fatalf("Create() metadata not preserved: %+v", key)
	}
	if key.QuotaResetAt == nil || !key.QuotaResetAt.After(time.Now().Add(27*24*time.Hour)) {
		t.Fatalf("Create() must open a one-month quota window: %+v", key.QuotaResetAt)
	}
	if key.AllowedModels == nil || len(key.AllowedModels) != 1 || key.AllowedModels[0] != "gpt-4o" {
		t.Fatalf("Create() allowed models = %v, want [gpt-4o]", key.AllowedModels)
	}
	if key.SecretCiphertext == plaintext || key.SecretCiphertext == "" {
		t.Fatalf("Create() key must carry ciphertext, not plaintext")
	}
	opened, err := sealer.Open(key.SecretCiphertext)
	if err != nil {
		t.Fatalf("Open(Create ciphertext) error = %v", err)
	}
	if opened != plaintext {
		t.Fatalf("Open(Create ciphertext) = %q, want %q", opened, plaintext)
	}

	items, err := service.List(ctx, "org-1", "ws-personal")
	if err != nil {
		t.Fatalf("List() error = %v", err)
	}
	if len(items) != 1 || items[0].ID != key.ID {
		t.Fatalf("List() = %+v, want the created key", items)
	}
	if strings.Contains(items[0].SecretCiphertext, plaintext) {
		t.Fatalf("stored ciphertext must not contain the plaintext")
	}

	if _, _, err := service.Create(
		ctx, "org-1", "ws-personal", "ci", nil, 0, nil,
	); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("duplicate Create() error = %v, want store.ErrConflict", err)
	}
}

func TestServiceCreateRejectsTeamWorkspace(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newTestService(t, personalWorkspaceFixture())

	_, _, err := service.Create(ctx, "org-1", "ws-team", "ci", nil, 0, nil)
	if !errors.Is(err, ErrNotPersonal) {
		t.Fatalf("Create(team) error = %v, want ErrNotPersonal", err)
	}
}

func TestServiceCreateRejectsNegativeMonthlyLimit(t *testing.T) {
	ctx := context.Background()
	service, keys, _ := newTestService(t, personalWorkspaceFixture())

	_, _, err := service.Create(ctx, "org-1", "ws-personal", "ci", nil, -1, nil)
	if !errors.Is(err, store.ErrValidation) {
		t.Fatalf("Create(negative limit) error = %v, want store.ErrValidation", err)
	}

	keys.mu.Lock()
	keyCount := len(keys.keys)
	keys.mu.Unlock()
	if keyCount != 0 {
		t.Fatalf("key count after rejected create = %d, want 0", keyCount)
	}
}

func TestServiceRotateInvalidatesOldHash(t *testing.T) {
	ctx := context.Background()
	service, _, sealer := newTestService(t, personalWorkspaceFixture())

	created, oldPlaintext, err := service.Create(ctx, "org-1", "ws-personal", "ci", nil, 0, nil)
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}

	rotated, newPlaintext, err := service.Rotate(ctx, "org-1", "ws-personal", created.ID)
	if err != nil {
		t.Fatalf("Rotate() error = %v", err)
	}
	if newPlaintext == oldPlaintext {
		t.Fatalf("Rotate() returned the old plaintext")
	}
	if rotated.ID != created.ID || rotated.Prefix != TokenPrefixOf(newPlaintext) {
		t.Fatalf("Rotate() key = %+v, want same ID with new prefix", rotated)
	}
	opened, err := sealer.Open(rotated.SecretCiphertext)
	if err != nil {
		t.Fatalf("Open(rotated ciphertext) error = %v", err)
	}
	if opened != newPlaintext {
		t.Fatalf("Open(rotated ciphertext) = %q, want new plaintext", opened)
	}

	if _, err := service.Resolve(ctx, HashToken(oldPlaintext)); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("Resolve(old hash) error = %v, want store.ErrNotFound", err)
	}
	resolved, err := service.Resolve(ctx, HashToken(newPlaintext))
	if err != nil {
		t.Fatalf("Resolve(new hash) error = %v", err)
	}
	if resolved.ID != created.ID {
		t.Fatalf("Resolve(new hash) ID = %q, want %q", resolved.ID, created.ID)
	}
}

func TestServiceRotateRevokedKeyNotFound(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newTestService(t, personalWorkspaceFixture())

	created, _, err := service.Create(ctx, "org-1", "ws-personal", "revoked", nil, 0, nil)
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if err := service.Revoke(ctx, "org-1", "ws-personal", created.ID); err != nil {
		t.Fatalf("Revoke() error = %v", err)
	}
	if _, _, err := service.Rotate(ctx, "org-1", "ws-personal", created.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("Rotate(revoked) error = %v, want store.ErrNotFound", err)
	}
}

func TestServiceRevokeMakesResolveNotFound(t *testing.T) {
	ctx := context.Background()
	service, _, _ := newTestService(t, personalWorkspaceFixture())

	created, plaintext, err := service.Create(ctx, "org-1", "ws-personal", "ci", nil, 0, nil)
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if _, err := service.Resolve(ctx, HashToken(plaintext)); err != nil {
		t.Fatalf("Resolve() before revoke error = %v", err)
	}

	if err := service.Revoke(ctx, "org-1", "ws-personal", created.ID); err != nil {
		t.Fatalf("Revoke() error = %v", err)
	}
	if _, err := service.Resolve(ctx, HashToken(plaintext)); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("Resolve() after revoke error = %v, want store.ErrNotFound", err)
	}

	if err := service.Revoke(ctx, "org-1", "ws-personal", "missing"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("Revoke(missing) error = %v, want store.ErrNotFound", err)
	}
}

func TestServiceConsumeDelegatesToStore(t *testing.T) {
	ctx := context.Background()
	service, keys, _ := newTestService(t, personalWorkspaceFixture())

	created, _, err := service.Create(ctx, "org-1", "ws-personal", "ci", nil, 0, nil)
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if err := service.Consume(ctx, created.ID, 42); err != nil {
		t.Fatalf("Consume() error = %v", err)
	}

	keys.mu.Lock()
	used := keys.keys[created.ID].TokensUsed
	keys.mu.Unlock()
	if used != 42 {
		t.Fatalf("TokensUsed = %d, want 42", used)
	}
}
