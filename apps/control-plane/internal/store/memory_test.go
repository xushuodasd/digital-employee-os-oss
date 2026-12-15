package store

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

const (
	testOrgID    = "00000000-0000-0000-0000-000000000001"
	testOtherOrg = "00000000-0000-0000-0000-000000000010"
	testUserID   = "00000000-0000-0000-0000-000000000002"
	testViewerID = "00000000-0000-0000-0000-000000000003"
)

func TestMemoryInstallIdempotencyAndAudit(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	install, replayed, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-1", "idem-1", "hash-1",
		[]string{"bid.read"}, false,
	)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if replayed || install.AppID != "bid-radar" {
		t.Fatalf("unexpected install: %+v replayed=%v", install, replayed)
	}

	replay, replayed, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-1", "idem-1", "hash-1",
		[]string{"bid.read"}, false,
	)
	if err != nil || !replayed || replay.ID != install.ID {
		t.Fatalf("expected idempotent replay, got %+v replayed=%v err=%v", replay, replayed, err)
	}

	_, _, err = st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-1", "idem-1", "hash-2",
		[]string{"bid.read"}, false,
	)
	if !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("expected idempotency conflict, got %v", err)
	}

	apps, err := st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list apps: %v", err)
	}
	found := false
	for _, app := range apps {
		if app.ID == "bid-radar" {
			found = app.Installed
		}
	}
	if !found {
		t.Fatalf("bid-radar should be installed")
	}

	audit, err := st.ListAudit(ctx, testOrgID, domain.AuditFilter{Limit: 50, Offset: 0})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	if len(audit) != 1 || audit[0].Action != "app.install" {
		t.Fatalf("unexpected audit: %+v", audit)
	}
}

func TestMemoryTenantIsolation(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.GetUser(ctx, testOtherOrg, testUserID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found, got %v", err)
	}
	audit, err := st.ListAudit(ctx, testOtherOrg, domain.AuditFilter{Limit: 50, Offset: 0})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	if len(audit) != 0 {
		t.Fatalf("other tenant should have no audit entries")
	}
}

func TestMemoryGrantValidation(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.CreateGrant(ctx, testOrgID, testUserID, "bid-radar", "trace-1", domain.GrantRequest{
		SubjectType: "user",
		SubjectID:   testViewerID,
		Scopes:      []string{"bid.read"},
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found before install, got %v", err)
	}

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-1", "idem-2", "hash-1",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install: %v", err)
	}

	if _, err := st.CreateGrant(ctx, testOrgID, testUserID, "bid-radar", "trace-1", domain.GrantRequest{
		SubjectType: "user",
		SubjectID:   testViewerID,
		Scopes:      []string{"bid.export"},
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected validation error, got %v", err)
	}

	if _, err := st.CreateGrant(ctx, testOrgID, testUserID, "bid-radar", "trace-1", domain.GrantRequest{
		SubjectType: "user",
		SubjectID:   testViewerID,
		Scopes:      []string{"bid.read"},
	}); err != nil {
		t.Fatalf("create grant: %v", err)
	}

	if err := st.UninstallApp(ctx, testOrgID, testUserID, "bid-radar", "trace-2"); err != nil {
		t.Fatalf("uninstall: %v", err)
	}
	if _, err := st.CreateGrant(ctx, testOrgID, testUserID, "bid-radar", "trace-3", domain.GrantRequest{
		SubjectType: "user",
		SubjectID:   testViewerID,
		Scopes:      []string{"bid.read"},
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found after uninstall, got %v", err)
	}
}

func TestMemoryReinstallAfterUninstall(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-1", "idem-reinstall-1", "hash-1",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install: %v", err)
	}
	if err := st.UninstallApp(ctx, testOrgID, testUserID, "bid-radar", "trace-2"); err != nil {
		t.Fatalf("uninstall: %v", err)
	}

	reinstall, replayed, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-3", "idem-reinstall-2", "hash-2",
		[]string{"bid.read"}, false,
	)
	if err != nil {
		t.Fatalf("reinstall: %v", err)
	}
	if replayed || reinstall.Status != "installed" {
		t.Fatalf("unexpected reinstall: %+v replayed=%v", reinstall, replayed)
	}

	apps, err := st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list apps: %v", err)
	}
	found := false
	for _, app := range apps {
		if app.ID == "bid-radar" && app.Installed {
			found = true
		}
	}
	if !found {
		t.Fatalf("bid-radar should be installed after reinstall")
	}
}

func TestMemoryAuditHashChain(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-audit-1", "idem-audit-1", "hash-audit-1",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install: %v", err)
	}
	if err := st.UninstallApp(ctx, testOrgID, testUserID, "bid-radar", "trace-audit-2"); err != nil {
		t.Fatalf("uninstall: %v", err)
	}

	verification, err := st.VerifyAudit(ctx, testOrgID)
	if err != nil {
		t.Fatalf("verify audit: %v", err)
	}
	if !verification.Valid || verification.Checked < 2 || verification.HeadHash == "" {
		t.Fatalf("verification = %+v", verification)
	}

	st.mu.Lock()
	var tamperedID int64
	for index := range st.audit {
		if st.audit[index].OrgID == testOrgID {
			st.audit[index].Action = "tampered"
			tamperedID = st.audit[index].ID
			break
		}
	}
	st.mu.Unlock()

	verification, err = st.VerifyAudit(ctx, testOrgID)
	if err != nil {
		t.Fatalf("verify tampered audit: %v", err)
	}
	if verification.Valid || verification.BrokenID != tamperedID {
		t.Fatalf("verification = %+v, want broken id %d", verification, tamperedID)
	}
}

func TestMemoryAuditTenantIsolation(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-audit-iso", "idem-audit-iso", "hash-audit-iso",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install: %v", err)
	}

	verification, err := st.VerifyAudit(ctx, testOtherOrg)
	if err != nil {
		t.Fatalf("verify other org audit: %v", err)
	}
	if !verification.Valid || verification.Checked != 0 || verification.HeadHash != "" {
		t.Fatalf("other org verification = %+v, want empty valid chain", verification)
	}
}

func TestMemoryHighRiskApprovalPolicy(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	thirdID := "00000000-0000-0000-0000-000000000004"
	st.users[thirdID] = domain.LoginUser{
		ID:          thirdID,
		OrgID:       testOrgID,
		Email:       "third@deos.local",
		DisplayName: "Third Approver",
		Roles:       []string{"viewer"},
	}

	if _, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-risk-1", domain.ApprovalCreate{
		Kind:      "contract",
		Title:     "高风险合同",
		Mode:      "any",
		Approvers: []string{testViewerID, thirdID},
		Submit:    true,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("any mode err = %v, want ErrValidation", err)
	}

	if _, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-risk-2", domain.ApprovalCreate{
		Kind:      "contract",
		Title:     "高风险合同",
		Mode:      "all",
		Approvers: []string{testViewerID},
		Submit:    true,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("one approver err = %v, want ErrValidation", err)
	}

	approval, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-risk-3", domain.ApprovalCreate{
		Kind:      "contract",
		Title:     "高风险合同",
		Mode:      "all",
		Approvers: []string{testViewerID, thirdID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create high-risk approval: %v", err)
	}
	if approval.Status != "pending" || len(approval.Steps) != 2 {
		t.Fatalf("approval = %+v", approval)
	}

	adminID := "00000000-0000-0000-0000-000000000005"
	st.users[adminID] = domain.LoginUser{
		ID:          adminID,
		OrgID:       testOrgID,
		Email:       "admin@deos.local",
		DisplayName: "Admin Override",
		Roles:       []string{"owner"},
	}
	if _, err := st.DecideApproval(
		ctx, testOrgID, approval.ID, adminID, true, "approved", "", "trace-risk-4",
	); !errors.Is(err, ErrForbidden) {
		t.Fatalf("admin override err = %v, want ErrForbidden", err)
	}

	first, err := st.DecideApproval(
		ctx, testOrgID, approval.ID, testViewerID, false, "approved", "同意", "trace-risk-5",
	)
	if err != nil {
		t.Fatalf("first approver: %v", err)
	}
	if first.Status != "pending" {
		t.Fatalf("status = %s, want pending", first.Status)
	}
	final, err := st.DecideApproval(
		ctx, testOrgID, approval.ID, thirdID, false, "approved", "同意", "trace-risk-6",
	)
	if err != nil {
		t.Fatalf("second approver: %v", err)
	}
	if final.Status != "approved" {
		t.Fatalf("status = %s, want approved", final.Status)
	}
}

func TestMemoryTenantApprovalPolicyOverride(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	thirdID := "00000000-0000-0000-0000-000000000004"
	st.users[thirdID] = domain.LoginUser{
		ID:          thirdID,
		OrgID:       testOrgID,
		Email:       "third@deos.local",
		DisplayName: "Third Approver",
		Roles:       []string{"viewer"},
	}

	// 关闭 payment 的双人复核后，单审批人、或签即可。
	if _, err := st.UpsertApprovalPolicy(
		ctx, testOrgID, testUserID, "trace-policy-1",
		domain.ApprovalPolicy{Kind: "payment", HighRisk: false, MinApprovers: 0},
	); err != nil {
		t.Fatalf("disable payment policy: %v", err)
	}
	if _, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-policy-2", domain.ApprovalCreate{
		Kind: "payment", Title: "单审批付款", Mode: "any",
		Approvers: []string{testViewerID}, Submit: true,
	}); err != nil {
		t.Fatalf("disabled payment should allow single approver: %v", err)
	}

	// 把 general 提升为高风险并保留 min=2。
	if _, err := st.UpsertApprovalPolicy(
		ctx, testOrgID, testUserID, "trace-policy-3",
		domain.ApprovalPolicy{Kind: "general", HighRisk: true, MinApprovers: 2},
	); err != nil {
		t.Fatalf("enable general policy: %v", err)
	}
	if _, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-policy-4", domain.ApprovalCreate{
		Kind: "general", Title: "单审批通用", Mode: "all",
		Approvers: []string{testViewerID}, Submit: true,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("general one approver err = %v, want ErrValidation", err)
	}
	approval, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-policy-5", domain.ApprovalCreate{
		Kind: "general", Title: "双人通用", Mode: "all",
		Approvers: []string{testViewerID, thirdID}, Submit: true,
	})
	if err != nil {
		t.Fatalf("general two approvers: %v", err)
	}
	if !approval.HighRisk {
		t.Fatalf("approval should be marked high risk: %+v", approval)
	}

	policies, err := st.ListApprovalPolicies(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list policies: %v", err)
	}
	configured := 0
	for _, policy := range policies {
		if policy.Configured {
			configured++
		}
	}
	if configured != 2 {
		t.Fatalf("configured policies = %d, want 2: %+v", configured, policies)
	}
}

func TestMemoryAuditAnchor(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	if _, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-anchor-1", domain.ApprovalCreate{
		Kind: "general", Title: "锚点审批", Mode: "any",
		Approvers: []string{testViewerID}, Submit: true,
	}); err != nil {
		t.Fatalf("create approval: %v", err)
	}

	anchor, err := st.AuditAnchor(ctx, testOrgID)
	if err != nil {
		t.Fatalf("audit anchor: %v", err)
	}
	verification, err := st.VerifyAudit(ctx, testOrgID)
	if err != nil {
		t.Fatalf("verify audit: %v", err)
	}
	if anchor.EntryCount != verification.Checked || anchor.HeadHash != verification.HeadHash {
		t.Fatalf("anchor = %+v, verification = %+v", anchor, verification)
	}
	if anchor.EntryCount < 1 || anchor.HeadHash == "" || anchor.LatestAt == nil {
		t.Fatalf("unexpected anchor: %+v", anchor)
	}

	empty, err := st.AuditAnchor(ctx, testOtherOrg)
	if err != nil {
		t.Fatalf("empty anchor: %v", err)
	}
	if empty.EntryCount != 0 || empty.HeadHash != "" || empty.LatestAt != nil {
		t.Fatalf("empty anchor = %+v", empty)
	}
}

func TestMemoryAppDetailReviewAndUpgrade(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	detail, err := st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail: %v", err)
	}
	if detail.Tagline == "" || detail.Description == "" {
		t.Fatalf("missing catalog metadata: %+v", detail)
	}
	if detail.RatingCount != 1 || detail.RatingAvg != 5 {
		t.Fatalf("seed rating = %v/%d", detail.RatingAvg, detail.RatingCount)
	}
	if len(detail.Versions) < 2 || len(detail.Highlights) < 3 || len(detail.Steps) < 3 {
		t.Fatalf("detail content incomplete: %+v", detail)
	}

	review, err := st.CreateAppReview(ctx, testOrgID, testUserID, "bid-radar", "trace-review", 3, "  好用  ")
	if err != nil {
		t.Fatalf("review: %v", err)
	}
	if review.Comment != "好用" || review.UserName == "" {
		t.Fatalf("unexpected review: %+v", review)
	}
	detail, err = st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail after review: %v", err)
	}
	if detail.RatingCount != 2 || detail.RatingAvg != 4 {
		t.Fatalf("rating after review = %v/%d", detail.RatingAvg, detail.RatingCount)
	}

	if _, err := st.CreateAppReview(ctx, testOrgID, testUserID, "bid-radar", "trace-review", 6, "x"); err == nil {
		t.Fatalf("expected invalid rating error")
	}

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-upgrade", "idem-upgrade", "hash-upgrade",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install old version: %v", err)
	}
	detail, err = st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail after install: %v", err)
	}
	if !detail.Installed || detail.InstalledVersion != "1.0.0" || !detail.UpdateAvailable {
		t.Fatalf("unexpected installed detail: %+v", detail)
	}

	upgraded, err := st.UpgradeApp(ctx, testOrgID, testUserID, "bid-radar", "trace-upgrade", []string{"bid.read", "bid.export"})
	if err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	if upgraded.Version != "1.1.0" || len(upgraded.GrantedScopes) != 2 {
		t.Fatalf("unexpected upgrade: %+v", upgraded)
	}
	if _, err := st.UpgradeApp(ctx, testOrgID, testUserID, "bid-radar", "trace-upgrade", nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict on second upgrade, got %v", err)
	}
	detail, err = st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail after upgrade: %v", err)
	}
	if detail.UpdateAvailable {
		t.Fatalf("update should be cleared after upgrade")
	}

	trial, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "deck", "1.0.0", "trace-trial", "idem-trial", "hash-trial",
		[]string{"deck.read"}, false,
	)
	if err != nil {
		t.Fatalf("install trial app: %v", err)
	}
	if trial.Plan != "trial" || trial.TrialEndsAt == nil {
		t.Fatalf("trial install = %+v", trial)
	}
}

func TestMemoryAppSubscriptionBilling(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	install, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "copilot", "1.0.0", "trace-sub-1", "idem-sub-1", "hash-sub-1",
		[]string{"ai.invoke"}, true,
	)
	if err != nil {
		t.Fatalf("subscribe install: %v", err)
	}
	if install.SubscriptionStatus != "active" || install.CurrentPeriodEnd == nil || install.SubscribedPriceCents != 9900 {
		t.Fatalf("unexpected subscription install: %+v", install)
	}
	wallet, _ := st.GetWallet(ctx, testOrgID)
	if wallet.BalanceMicros != 1_000_000 {
		t.Fatalf("wallet after subscribe = %+v", wallet)
	}

	again, err := st.SubscribeApp(ctx, testOrgID, testUserID, "copilot", "trace-sub-2")
	if err != nil {
		t.Fatalf("repeat subscribe: %v", err)
	}
	if again.CurrentPeriodEnd == nil || !again.CurrentPeriodEnd.Equal(*install.CurrentPeriodEnd) {
		t.Fatalf("repeat subscribe changed period: %+v", again)
	}
	wallet, _ = st.GetWallet(ctx, testOrgID)
	if wallet.BalanceMicros != 1_000_000 {
		t.Fatalf("repeat subscribe charged again: %+v", wallet)
	}

	canceled, err := st.CancelAppSubscription(ctx, testOrgID, testUserID, "copilot", "trace-sub-3")
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if canceled.SubscriptionStatus != "canceled" {
		t.Fatalf("cancel status = %s", canceled.SubscriptionStatus)
	}

	// 取消后仍可使用到周期结束；续订从原周期结束时间开始并再次扣费。
	st.mu.Lock()
	st.wallets[testOrgID].BalanceMicros += 100_000_000
	st.mu.Unlock()
	renewed, err := st.SubscribeApp(ctx, testOrgID, testUserID, "copilot", "trace-sub-4")
	if err != nil {
		t.Fatalf("renew after cancel: %v", err)
	}
	if renewed.SubscriptionStatus != "active" || renewed.CurrentPeriodEnd == nil {
		t.Fatalf("renewed install: %+v", renewed)
	}
	if !renewed.CurrentPeriodEnd.After(*install.CurrentPeriodEnd) {
		t.Fatalf("renewal did not extend period")
	}

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "ai-governance", "1.0.0", "trace-sub-5", "idem-sub-5", "hash-sub-5",
		[]string{"model.read"}, true,
	); !errors.Is(err, ErrInsufficientBalance) {
		t.Fatalf("expected insufficient balance, got %v", err)
	}
	if _, ok := st.installs[installKey(testOrgID, "ai-governance")]; ok {
		t.Fatalf("failed subscription must not install app")
	}

	if _, err := st.SubscribeApp(ctx, testOrgID, testUserID, "deck", "trace-sub-6"); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected validation for free trial app, got %v", err)
	}
}

func TestMemoryAppRefund(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "copilot", "1.0.0", "trace-refund-1", "idem-refund-1", "hash-refund-1",
		[]string{"ai.invoke"}, true,
	); err != nil {
		t.Fatalf("subscribe install: %v", err)
	}
	wallet, err := st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("wallet: %v", err)
	}
	if wallet.BalanceMicros != 1_000_000 {
		t.Fatalf("wallet after subscribe = %d", wallet.BalanceMicros)
	}

	refunded, err := st.RefundAppSubscription(ctx, testOrgID, testUserID, "copilot", "trace-refund-2")
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if refunded.SubscriptionStatus != "expired" || refunded.CurrentPeriodEnd == nil {
		t.Fatalf("refunded install = %+v", refunded)
	}
	wallet, err = st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("wallet after refund: %v", err)
	}
	if wallet.BalanceMicros < 99_990_000 || wallet.BalanceMicros > 100_000_000 {
		t.Fatalf("wallet after refund = %d, want ~100000000", wallet.BalanceMicros)
	}

	ledger, err := st.ListLedger(ctx, testOrgID, 20, 0)
	if err != nil {
		t.Fatalf("ledger: %v", err)
	}
	var refundEntry *domain.LedgerEntry
	for i := range ledger {
		if ledger[i].EntryType == "refund" && ledger[i].AppID == "copilot" {
			refundEntry = &ledger[i]
			break
		}
	}
	if refundEntry == nil || refundEntry.AmountMicros <= 0 {
		t.Fatalf("refund ledger = %+v", refundEntry)
	}

	if _, err := st.RefundAppSubscription(ctx, testOrgID, testUserID, "copilot", "trace-refund-3"); !errors.Is(err, ErrConflict) {
		t.Fatalf("second refund err = %v, want ErrConflict", err)
	}
	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "deck", "1.0.0", "trace-refund-4", "idem-refund-4", "hash-refund-4",
		[]string{"deck.read"}, false,
	); err != nil {
		t.Fatalf("install trial: %v", err)
	}
	if _, err := st.RefundAppSubscription(ctx, testOrgID, testUserID, "deck", "trace-refund-5"); !errors.Is(err, ErrValidation) {
		t.Fatalf("trial refund err = %v, want ErrValidation", err)
	}

	audits, err := st.ListAudit(ctx, testOrgID, domain.AuditFilter{Limit: 50, Offset: 0})
	if err != nil {
		t.Fatalf("audit: %v", err)
	}
	refundAudits := 0
	for _, entry := range audits {
		if entry.Action == "app.subscription.refund" {
			refundAudits++
		}
	}
	if refundAudits != 1 {
		t.Fatalf("refund audits = %d, want 1", refundAudits)
	}
}

func TestMemoryPlatformAppStatus(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	platformOrgID := "00000000-0000-0000-0000-000000000020"
	platformUserID := "00000000-0000-0000-0000-000000000020"

	apps, err := st.ListPlatformApps(ctx)
	if err != nil {
		t.Fatalf("list platform apps: %v", err)
	}
	if !slices.ContainsFunc(apps, func(app domain.App) bool { return app.ID == "bid-radar" }) {
		t.Fatal("bid-radar missing from platform catalog")
	}

	if _, err := st.SetAppStatus(ctx, platformOrgID, platformUserID, "bid-radar", "hidden", "trace-status-1"); err != nil {
		t.Fatalf("hide app: %v", err)
	}
	tenantApps, err := st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("tenant apps: %v", err)
	}
	for _, app := range tenantApps {
		if app.ID == "bid-radar" {
			t.Fatalf("hidden app should not be listed for tenant")
		}
	}
	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.1.0", "trace-hidden", "idem-hidden", "hash-hidden",
		[]string{"bid.read"}, false,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("install hidden app err = %v, want ErrNotFound", err)
	}

	if _, err := st.SetAppStatus(ctx, platformOrgID, platformUserID, "bid-radar", "published", "trace-status-2"); err != nil {
		t.Fatalf("publish app: %v", err)
	}
	tenantApps, err = st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("tenant apps after publish: %v", err)
	}
	found := false
	for _, app := range tenantApps {
		if app.ID == "bid-radar" {
			found = true
		}
	}
	if !found {
		t.Fatalf("published app missing from tenant catalog")
	}

	if _, err := st.SetAppStatus(ctx, platformOrgID, platformUserID, "bid-radar", "deleted", "trace-status-3"); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid status err = %v, want ErrValidation", err)
	}
}
