package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func postgresWorkspaceAIKeyFixture(workspaceID, name, hash string) domain.WorkspaceAIKey {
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

func ensureWorkspaceAIKeyWorkspace(
	t *testing.T, ctx context.Context, st *Postgres, orgID, ownerID string,
) domain.Workspace {
	t.Helper()
	workspace, _, err := st.EnsurePersonalWorkspace(
		ctx, orgID, ownerID, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure personal workspace for %s/%s: %v", orgID, ownerID, err)
	}
	return workspace
}

func TestPostgresWorkspaceAIKeyLifecycle(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)

	workspace := ensureWorkspaceAIKeyWorkspace(t, ctx, st, testOrgID, testUserID)
	otherWorkspace := ensureWorkspaceAIKeyWorkspace(t, ctx, st, testOrgID, testViewerID)
	otherOrgWorkspace := ensureWorkspaceAIKeyWorkspace(
		t, ctx, st, testOtherOrg, "00000000-0000-0000-0000-000000000011",
	)

	base := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	first := postgresWorkspaceAIKeyFixture(workspace.ID, "default", "hash-default")
	first.CreatedAt = base
	first.RotatedAt = base
	inserted, err := st.InsertWorkspaceAIKey(ctx, first)
	if err != nil {
		t.Fatalf("insert: %v", err)
	}
	if inserted.ID == "" || inserted.Status != "active" {
		t.Fatalf("unexpected inserted key: %+v", inserted)
	}
	if inserted.CreatedAt.IsZero() || inserted.RotatedAt.IsZero() {
		t.Fatalf("expected seeded timestamps, got %+v", inserted)
	}
	if inserted.TokenHash != "" {
		t.Fatalf("insert must not return token hash, got %q", inserted.TokenHash)
	}
	if inserted.SecretCiphertext != "ciphertext-hash-default" {
		t.Fatalf("secret ciphertext not preserved: %q", inserted.SecretCiphertext)
	}
	if len(inserted.AllowedModels) != 1 || inserted.AllowedModels[0] != "model-a" {
		t.Fatalf("allowed models not preserved: %+v", inserted.AllowedModels)
	}

	got, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, inserted.ID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got.Name != "default" || got.Prefix != "dwk_abcd1234" || got.TokensUsed != 0 {
		t.Fatalf("unexpected key: %+v", got)
	}
	if got.MonthlyTokenLimit != 100 || got.SecretCiphertext != "ciphertext-hash-default" {
		t.Fatalf("key limits or ciphertext lost: %+v", got)
	}
	if got.TokenHash != "" {
		t.Fatalf("get must not return token hash, got %q", got.TokenHash)
	}

	found, err := st.FindActiveWorkspaceAIKeyByName(ctx, testOrgID, workspace.ID, "default")
	if err != nil || found.ID != inserted.ID {
		t.Fatalf("find by name = %+v, %v", found, err)
	}

	// 列表按创建时间倒序，且只返回本工作区。
	for index, name := range []string{"middle", "newest"} {
		key := postgresWorkspaceAIKeyFixture(workspace.ID, name, "hash-"+name)
		key.CreatedAt = base.Add(time.Duration(index+1) * time.Hour)
		key.RotatedAt = key.CreatedAt
		if _, err := st.InsertWorkspaceAIKey(ctx, key); err != nil {
			t.Fatalf("insert %s: %v", name, err)
		}
	}
	otherSpaceKey := postgresWorkspaceAIKeyFixture(otherWorkspace.ID, "default", "hash-other-space")
	if _, err := st.InsertWorkspaceAIKey(ctx, otherSpaceKey); err != nil {
		t.Fatalf("insert other workspace key: %v", err)
	}

	list, err := st.ListWorkspaceAIKeys(ctx, testOrgID, workspace.ID)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(list) != 3 {
		t.Fatalf("list length = %d, want 3: %+v", len(list), list)
	}
	for index, want := range []string{"newest", "middle", "default"} {
		if list[index].Name != want {
			t.Fatalf("list[%d].Name = %q, want %q", index, list[index].Name, want)
		}
	}

	resolved, err := st.ResolveWorkspaceAIKeyHash(ctx, "hash-default")
	if err != nil || resolved.ID != inserted.ID {
		t.Fatalf("resolve = %+v, %v", resolved, err)
	}
	if resolved.LastUsedAt == nil {
		t.Fatalf("resolve should record last_used_at")
	}
	if resolved.SecretCiphertext != "" || resolved.TokenHash != "" {
		t.Fatalf("resolve must not return secrets: %+v", resolved)
	}
	afterResolve, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, inserted.ID)
	if err != nil || afterResolve.LastUsedAt == nil {
		t.Fatalf("last_used_at not persisted: %+v, %v", afterResolve, err)
	}

	// 同组织和跨组织都不可见。
	if _, err := st.GetWorkspaceAIKey(ctx, testOrgID, otherWorkspace.ID, inserted.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-workspace get error = %v, want ErrNotFound", err)
	}
	if _, err := st.GetWorkspaceAIKey(ctx, testOtherOrg, workspace.ID, inserted.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org get error = %v, want ErrNotFound", err)
	}
	if _, err := st.FindActiveWorkspaceAIKeyByName(ctx, testOtherOrg, workspace.ID, "default"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org find error = %v, want ErrNotFound", err)
	}
	otherOrgList, err := st.ListWorkspaceAIKeys(ctx, testOtherOrg, otherOrgWorkspace.ID)
	if err != nil {
		t.Fatalf("cross-org list: %v", err)
	}
	if len(otherOrgList) != 0 {
		t.Fatalf("cross-org list = %+v, want empty", otherOrgList)
	}

	// RLS：没有租户上下文时 deos_app 看不到任何密钥。
	var visible int
	if err := appPool.QueryRow(ctx, `SELECT count(*) FROM workspace_ai_keys`).Scan(&visible); err != nil {
		t.Fatalf("query without tenant context: %v", err)
	}
	if visible != 0 {
		t.Fatalf("workspace_ai_keys without tenant context = %d, want 0", visible)
	}
}

func TestPostgresWorkspaceAIKeyConflictRotateRevoke(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	workspace := ensureWorkspaceAIKeyWorkspace(t, ctx, st, testOrgID, testUserID)
	otherWorkspace := ensureWorkspaceAIKeyWorkspace(t, ctx, st, testOrgID, testViewerID)

	first, err := st.InsertWorkspaceAIKey(ctx, postgresWorkspaceAIKeyFixture(workspace.ID, "default", "hash-1"))
	if err != nil {
		t.Fatalf("insert first: %v", err)
	}
	if _, err := st.InsertWorkspaceAIKey(ctx, postgresWorkspaceAIKeyFixture(workspace.ID, "default", "hash-2")); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate active name error = %v, want ErrConflict", err)
	}
	if _, err := st.InsertWorkspaceAIKey(ctx, postgresWorkspaceAIKeyFixture(workspace.ID, "other", "hash-1")); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate token hash error = %v, want ErrConflict", err)
	}
	// 不同工作区可以使用同名密钥。
	if _, err := st.InsertWorkspaceAIKey(ctx, postgresWorkspaceAIKeyFixture(otherWorkspace.ID, "default", "hash-3")); err != nil {
		t.Fatalf("same name in other workspace: %v", err)
	}

	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, workspace.ID, first.ID, "hash-3", "dwk_dup00000", "conflict", time.Now().UTC(),
	); !errors.Is(err, ErrConflict) {
		t.Fatalf("rotate to existing hash error = %v, want ErrConflict", err)
	}
	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, workspace.ID, first.ID, "", "dwk_empty", "cipher", time.Now().UTC(),
	); !errors.Is(err, ErrValidation) {
		t.Fatalf("rotate with empty hash error = %v, want ErrValidation", err)
	}

	rotatedAt := time.Date(2026, 12, 8, 9, 30, 0, 0, time.UTC)
	rotated, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, workspace.ID, first.ID, "new-hash", "dwk_newprefi", "new-cipher", rotatedAt,
	)
	if err != nil {
		t.Fatalf("rotate: %v", err)
	}
	if rotated.ID != first.ID || rotated.Prefix != "dwk_newprefi" || rotated.SecretCiphertext != "new-cipher" {
		t.Fatalf("unexpected rotated key: %+v", rotated)
	}
	if !rotated.RotatedAt.Equal(rotatedAt) {
		t.Fatalf("RotatedAt = %v, want %v", rotated.RotatedAt, rotatedAt)
	}
	if _, err := st.ResolveWorkspaceAIKeyHash(ctx, "hash-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old hash resolve error = %v, want ErrNotFound", err)
	}
	if resolved, err := st.ResolveWorkspaceAIKeyHash(ctx, "new-hash"); err != nil || resolved.ID != first.ID {
		t.Fatalf("new hash resolve = %+v, %v", resolved, err)
	}
	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, otherWorkspace.ID, first.ID, "x", "y", "z", rotatedAt,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-workspace rotate error = %v, want ErrNotFound", err)
	}

	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, workspace.ID, first.ID); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	// 重复吊销保持幂等。
	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, workspace.ID, first.ID); err != nil {
		t.Fatalf("second revoke: %v", err)
	}
	if _, err := st.ResolveWorkspaceAIKeyHash(ctx, "new-hash"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("resolve revoked error = %v, want ErrNotFound", err)
	}
	revoked, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, first.ID)
	if err != nil || revoked.Status != "revoked" {
		t.Fatalf("get revoked = %+v, %v", revoked, err)
	}
	if _, err := st.FindActiveWorkspaceAIKeyByName(ctx, testOrgID, workspace.ID, "default"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("find revoked by name error = %v, want ErrNotFound", err)
	}
	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, workspace.ID, first.ID, "revoked-hash", "dwk_revoked0", "revoked-cipher", rotatedAt,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("rotate revoked error = %v, want ErrNotFound", err)
	}
	if err := st.RevokeWorkspaceAIKey(ctx, testOrgID, otherWorkspace.ID, first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-workspace revoke error = %v, want ErrNotFound", err)
	}
	// 吊销后同名 active 密钥可以重新创建（对应部分唯一索引）。
	if _, err := st.InsertWorkspaceAIKey(ctx, postgresWorkspaceAIKeyFixture(workspace.ID, "default", "hash-4")); err != nil {
		t.Fatalf("recreate after revoke: %v", err)
	}

	// 过期但仍为 active 的密钥不能轮换出新令牌。
	past := time.Now().UTC().Add(-time.Hour)
	expiredFixture := postgresWorkspaceAIKeyFixture(workspace.ID, "expired", "expired-hash")
	expiredFixture.ExpiresAt = &past
	expired, err := st.InsertWorkspaceAIKey(ctx, expiredFixture)
	if err != nil {
		t.Fatalf("insert expired key: %v", err)
	}
	if _, err := st.RotateWorkspaceAIKeySecret(
		ctx, testOrgID, workspace.ID, expired.ID, "expired-new-hash", "dwk_expired1", "expired-cipher", rotatedAt,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired rotate error = %v, want ErrNotFound", err)
	}
}

func TestPostgresWorkspaceAIKeyConsumeQuota(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	workspace := ensureWorkspaceAIKeyWorkspace(t, ctx, st, testOrgID, testUserID)

	limited := postgresWorkspaceAIKeyFixture(workspace.ID, "limited", "limited-hash")
	limited.MonthlyTokenLimit = 100
	limitedKey, err := st.InsertWorkspaceAIKey(ctx, limited)
	if err != nil {
		t.Fatalf("insert limited: %v", err)
	}

	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, 40); err != nil {
		t.Fatalf("consume 40: %v", err)
	}
	got, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, limitedKey.ID)
	if err != nil || got.TokensUsed != 40 {
		t.Fatalf("after consume 40: %+v, %v", got, err)
	}
	if got.LastUsedAt == nil {
		t.Fatalf("consume should record last_used_at")
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, 60); err != nil {
		t.Fatalf("consume to limit: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, 1); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("over-limit consume error = %v, want ErrQuotaExceeded", err)
	}
	got, err = st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, limitedKey.ID)
	if err != nil || got.TokensUsed != 101 {
		t.Fatalf("quota-rejected usage must still accumulate: %+v, %v", got, err)
	}

	// 累加后会超限的请求也必须落库，否则预检查永远无法判定耗尽（99 + 2）。
	saturating := postgresWorkspaceAIKeyFixture(workspace.ID, "saturating", "saturating-hash")
	saturating.MonthlyTokenLimit = 100
	saturatingKey, err := st.InsertWorkspaceAIKey(ctx, saturating)
	if err != nil {
		t.Fatalf("insert saturating: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, saturatingKey.ID, 99); err != nil {
		t.Fatalf("consume 99: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, saturatingKey.ID, 2); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("cross-limit consume error = %v, want ErrQuotaExceeded", err)
	}
	got, err = st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, saturatingKey.ID)
	if err != nil || got.TokensUsed != 101 {
		t.Fatalf("cross-limit usage must accumulate: %+v, %v", got, err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, limitedKey.ID, -1); !errors.Is(err, ErrValidation) {
		t.Fatalf("negative consume error = %v, want ErrValidation", err)
	}

	// 0 表示不限：累加但不返回配额错误。
	unlimited := postgresWorkspaceAIKeyFixture(workspace.ID, "unlimited", "unlimited-hash")
	unlimited.MonthlyTokenLimit = 0
	unlimitedKey, err := st.InsertWorkspaceAIKey(ctx, unlimited)
	if err != nil {
		t.Fatalf("insert unlimited: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, unlimitedKey.ID, 1_000_000); err != nil {
		t.Fatalf("unlimited consume: %v", err)
	}
	got, err = st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, unlimitedKey.ID)
	if err != nil || got.TokensUsed != 1_000_000 {
		t.Fatalf("unlimited tokens = %+v, %v", got, err)
	}

	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, "00000000-0000-0000-0000-0000000000ff", 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("consume missing key error = %v, want ErrNotFound", err)
	}
}

func TestPostgresWorkspaceAIKeyConsumeResetsQuotaWindow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	workspace := ensureWorkspaceAIKeyWorkspace(t, ctx, st, testOrgID, testUserID)

	resetAt := time.Now().UTC().Add(-time.Hour)
	resetting := postgresWorkspaceAIKeyFixture(workspace.ID, "resetting", "reset-hash")
	resetting.MonthlyTokenLimit = 50
	resetting.TokensUsed = 40
	resetting.QuotaResetAt = &resetAt
	resetKey, err := st.InsertWorkspaceAIKey(ctx, resetting)
	if err != nil {
		t.Fatalf("insert resetting key: %v", err)
	}
	before, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, resetKey.ID)
	if err != nil || before.TokensUsed != 40 || before.QuotaResetAt == nil {
		t.Fatalf("seeded key = %+v, %v", before, err)
	}

	// 配额窗口已过期：先归零并推进窗口，再累加本次用量。
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, resetKey.ID, 20); err != nil {
		t.Fatalf("consume after reset: %v", err)
	}
	afterReset, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, resetKey.ID)
	if err != nil || afterReset.TokensUsed != 20 {
		t.Fatalf("tokens after reset = %+v, %v", afterReset, err)
	}
	if afterReset.QuotaResetAt == nil || !afterReset.QuotaResetAt.After(time.Now()) {
		t.Fatalf("quota window not advanced: %+v", afterReset.QuotaResetAt)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, resetKey.ID, 30); err != nil {
		t.Fatalf("consume to reset limit: %v", err)
	}
	if err := st.ConsumeWorkspaceAIKeyTokens(ctx, resetKey.ID, 1); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("over-limit after reset error = %v, want ErrQuotaExceeded", err)
	}
	afterOverLimit, err := st.GetWorkspaceAIKey(ctx, testOrgID, workspace.ID, resetKey.ID)
	if err != nil || afterOverLimit.TokensUsed != 51 {
		t.Fatalf("over-limit after reset must accumulate: %+v, %v", afterOverLimit, err)
	}
}
