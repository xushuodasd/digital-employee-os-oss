package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

const (
	waiTestWorkspaceID = "11111111-1111-1111-1111-111111111111"
	waiTestOtherSpace  = "22222222-2222-2222-2222-222222222222"
)

func newWorkspaceAIKey(workspaceID, name, hash string) domain.WorkspaceAIKey {
	return domain.WorkspaceAIKey{
		OrgID:             testOrgID,
		UserID:            testUserID,
		WorkspaceID:       workspaceID,
		Name:              name,
		Prefix:            "dwk_abcd1234",
		Status:            "active",
		AllowedModels:     []string{"model-a"},
		MonthlyTokenLimit: 100,
		TokenHash:         hash,
		SecretCiphertext:  "ciphertext-" + hash,
	}
}

func TestMemoryWorkspaceAIKeyInsertAndLookup(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	inserted, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestWorkspaceID, "default", "hash-default"))
	if err != nil {
		t.Fatalf("insert: %v", err)
	}
	if inserted.ID == "" || inserted.Status != "active" {
		t.Fatalf("unexpected inserted key: %+v", inserted)
	}
	if inserted.CreatedAt.IsZero() || inserted.RotatedAt.IsZero() {
		t.Fatalf("expected seeded timestamps, got %+v", inserted)
	}
	if len(inserted.AllowedModels) != 1 || inserted.AllowedModels[0] != "model-a" {
		t.Fatalf("allowed models not preserved: %+v", inserted.AllowedModels)
	}

	got, err := st.GetWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, inserted.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got.Name != "default" || got.Prefix != "dwk_abcd1234" || got.TokensUsed != 0 {
		t.Fatalf("unexpected key: %+v", got)
	}
	if got.SecretCiphertext != "ciphertext-hash-default" {
		t.Fatalf("secret ciphertext not preserved: %q", got.SecretCiphertext)
	}

	found, err := st.FindActiveWorkspaceAIKeyByName(ctx, testOrgID, waiTestWorkspaceID, "default")
	if err != nil || found.ID != inserted.ID {
		t.Fatalf("find by name = %+v, %v", found, err)
	}

	resolved, err := st.ResolveWorkspaceAIKeyHash(ctx, "hash-default")
	if err != nil || resolved.ID != inserted.ID {
		t.Fatalf("resolve = %+v, %v", resolved, err)
	}
	if resolved.LastUsedAt == nil {
		t.Fatalf("resolve should record last_used_at")
	}

	if _, err := st.GetWorkspaceAIKey(ctx, testOrgID, waiTestOtherSpace, inserted.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-workspace get error = %v, want ErrNotFound", err)
	}
	if _, err := st.GetWorkspaceAIKey(ctx, testOtherOrg, waiTestWorkspaceID, inserted.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org get error = %v, want ErrNotFound", err)
	}
}

func TestMemoryWorkspaceAIKeyActiveNameConflict(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	first, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestWorkspaceID, "default", "hash-1"))
	if err != nil {
		t.Fatalf("insert first: %v", err)
	}

	if _, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestWorkspaceID, "default", "hash-2")); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate active name error = %v, want ErrConflict", err)
	}

	// 不同工作区可以使用同名密钥。
	if _, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestOtherSpace, "default", "hash-3")); err != nil {
		t.Fatalf("same name in other workspace: %v", err)
	}

	// 吊销后同名 active 密钥可以重新创建（对应部分唯一索引）。
	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, first.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if _, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestWorkspaceID, "default", "hash-4")); err != nil {
		t.Fatalf("recreate after revoke: %v", err)
	}
}

func TestMemoryWorkspaceAIKeyListOrder(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	base := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	for i, name := range []string{"oldest", "middle", "newest"} {
		key := newWorkspaceAIKey(waiTestWorkspaceID, name, "hash-"+name)
		key.CreatedAt = base.Add(time.Duration(i) * time.Hour)
		key.RotatedAt = key.CreatedAt
		if _, err := st.InsertWorkspaceAIKey(ctx, key); err != nil {
			t.Fatalf("insert %s: %v", name, err)
		}
	}
	other := newWorkspaceAIKey(waiTestOtherSpace, "other", "hash-other")
	if _, err := st.InsertWorkspaceAIKey(ctx, other); err != nil {
		t.Fatalf("insert other workspace: %v", err)
	}

	items, err := st.ListWorkspaceAIKeys(ctx, testOrgID, waiTestWorkspaceID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(items) != 3 {
		t.Fatalf("list length = %d, want 3: %+v", len(items), items)
	}
	for i, want := range []string{"newest", "middle", "oldest"} {
		if items[i].Name != want {
			t.Fatalf("items[%d].Name = %q, want %q", i, items[i].Name, want)
		}
	}

	resolved, err := st.ResolveWorkspaceAIKeyHash(ctx, "hash-other")
	if err != nil || resolved.WorkspaceID != waiTestOtherSpace {
		t.Fatalf("resolve other workspace = %+v, %v", resolved, err)
	}
}

func TestMemoryWorkspaceAIKeyRotate(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	key, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestWorkspaceID, "default", "old-hash"))
	if err != nil {
		t.Fatalf("insert: %v", err)
	}

	rotatedAt := time.Date(2026, 12, 8, 9, 30, 0, 0, time.UTC)
	rotated, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, waiTestWorkspaceID, key.ID, "new-hash", "dwk_newprefi", "new-cipher", rotatedAt,
	)
	if err != nil {
		t.Fatalf("rotate: %v", err)
	}
	if rotated.ID != key.ID || rotated.Prefix != "dwk_newprefi" || rotated.SecretCiphertext != "new-cipher" {
		t.Fatalf("unexpected rotated key: %+v", rotated)
	}
	if !rotated.RotatedAt.Equal(rotatedAt) {
		t.Fatalf("RotatedAt = %v, want %v", rotated.RotatedAt, rotatedAt)
	}

	if _, err := st.ResolveWorkspaceAIKeyHash(ctx, "old-hash"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old hash resolve error = %v, want ErrNotFound", err)
	}
	resolved, err := st.ResolveWorkspaceAIKeyHash(ctx, "new-hash")
	if err != nil || resolved.ID != key.ID {
		t.Fatalf("new hash resolve = %+v, %v", resolved, err)
	}

	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, waiTestOtherSpace, key.ID, "x", "y", "z", rotatedAt,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-workspace rotate error = %v, want ErrNotFound", err)
	}

	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, key.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, waiTestWorkspaceID, key.ID, "revoked-hash", "dwk_revoked0", "revoked-cipher", rotatedAt,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked rotate error = %v, want ErrNotFound", err)
	}

	// 过期但仍为 active 的密钥也不能轮换出新令牌。
	expiredAt := time.Now().UTC().Add(-time.Hour)
	expired := newWorkspaceAIKey(waiTestWorkspaceID, "expired", "expired-hash")
	expired.ExpiresAt = &expiredAt
	expiredKey, err := st.InsertWorkspaceAIKey(ctx, expired)
	if err != nil {
		t.Fatalf("insert expired key: %v", err)
	}
	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, waiTestWorkspaceID, expiredKey.ID, "expired-new-hash", "dwk_expired1", "expired-cipher", rotatedAt,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired rotate error = %v, want ErrNotFound", err)
	}
}

func TestMemoryWorkspaceAIKeyRevoke(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	key, err := st.InsertWorkspaceAIKey(ctx, newWorkspaceAIKey(waiTestWorkspaceID, "default", "revoke-hash"))
	if err != nil {
		t.Fatalf("insert: %v", err)
	}
	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, key.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	// 重复吊销保持幂等。
	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, key.ID); err != nil {
		t.Fatalf("second revoke: %v", err)
	}

	if _, err := st.ResolveWorkspaceAIKeyHash(ctx, "revoke-hash"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("resolve revoked error = %v, want ErrNotFound", err)
	}
	got, err := st.GetWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, key.ID)
	if err != nil || got.Status != "revoked" {
		t.Fatalf("get revoked = %+v, %v", got, err)
	}
	if _, err := st.FindActiveWorkspaceAIKeyByName(ctx, testOrgID, waiTestWorkspaceID, "default"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("find revoked by name error = %v, want ErrNotFound", err)
	}
	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, waiTestOtherSpace, key.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-workspace revoke error = %v, want ErrNotFound", err)
	}
}

func TestMemoryWorkspaceAIKeyConsumeQuota(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	limited := newWorkspaceAIKey(waiTestWorkspaceID, "limited", "limited-hash")
	limited.MonthlyTokenLimit = 100
	limitedKey, err := st.InsertWorkspaceAIKey(ctx, limited)
	if err != nil {
		t.Fatalf("insert limited: %v", err)
	}

	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, 40); err != nil {
		t.Fatalf("consume 40: %v", err)
	}
	got, err := st.GetWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, limitedKey.ID)
	if err != nil || got.TokensUsed != 40 {
		t.Fatalf("after consume 40: %+v, %v", got, err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, 60); err != nil {
		t.Fatalf("consume to limit: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, 1); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("over-limit consume error = %v, want ErrQuotaExceeded", err)
	}
	got, err = st.GetWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, limitedKey.ID)
	if err != nil || got.TokensUsed != 101 {
		t.Fatalf("quota-rejected usage must still accumulate: %+v, %v", got, err)
	}

	// 窗口到期后归零再累加，避免密钥被永久锁死。
	resetAt := time.Now().UTC().Add(-time.Hour)
	resetting := newWorkspaceAIKey(waiTestWorkspaceID, "resetting", "resetting-hash")
	resetting.MonthlyTokenLimit = 50
	resetting.TokensUsed = 40
	resetting.QuotaResetAt = &resetAt
	resetKey, err := st.InsertWorkspaceAIKey(ctx, resetting)
	if err != nil {
		t.Fatalf("insert resetting: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, resetKey.ID, 20); err != nil {
		t.Fatalf("consume after reset: %v", err)
	}
	got, err = st.GetWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, resetKey.ID)
	if err != nil || got.TokensUsed != 20 {
		t.Fatalf("tokens after reset = %+v, %v", got, err)
	}
	if got.QuotaResetAt == nil || !got.QuotaResetAt.After(time.Now()) {
		t.Fatalf("quota window not advanced: %+v", got.QuotaResetAt)
	}

	// 0 表示不限：累加但不返回配额错误。
	unlimited := newWorkspaceAIKey(waiTestWorkspaceID, "unlimited", "unlimited-hash")
	unlimited.MonthlyTokenLimit = 0
	unlimitedKey, err := st.InsertWorkspaceAIKey(ctx, unlimited)
	if err != nil {
		t.Fatalf("insert unlimited: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, unlimitedKey.ID, 1_000_000); err != nil {
		t.Fatalf("unlimited consume: %v", err)
	}
	got, err = st.GetWorkspaceAIKey(ctx, testOrgID, waiTestWorkspaceID, unlimitedKey.ID)
	if err != nil || got.TokensUsed != 1_000_000 {
		t.Fatalf("unlimited tokens = %+v, %v", got, err)
	}

	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, "missing-key", 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("consume missing key error = %v, want ErrNotFound", err)
	}
}
