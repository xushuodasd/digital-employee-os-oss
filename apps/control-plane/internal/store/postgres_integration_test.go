package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

func setupPostgres(t *testing.T) (*Postgres, *pgxpool.Pool, context.Context) {
	t.Helper()

	ctx := context.Background()
	migrationPool, appPool := testdb.Open(t)

	if err := db.Migrate(ctx, migrationPool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, err := migrationPool.Exec(ctx,
		`TRUNCATE workspace_ai_keys, personal_app_records, personal_apps,
		 employee_runs, digital_employees,
		 task_confirmations, desktop_tasks, desktop_webhooks, personal_access_tokens,
		 billing_budget_holds, billing_budgets, billing_ledger, billing_reservations, wallets,
		 copilot_tool_calls, copilot_messages, copilot_conversations,
		 decks, approval_comments, approval_events, approval_steps, approval_requests,
		 approval_templates, approval_policies,
		 report_deliveries, reports, report_channels,
		 workbuddy_task_events, workbuddy_tasks, workbuddy_devices, workbuddy_pairing_codes,
		 browser_sessions,
		 app_grants, app_installs, app_reviews, idempotency_keys, audit_log RESTART IDENTITY CASCADE`,
	); err != nil {
		t.Fatalf("clean test tables: %v", err)
	}
	// 清理其他测试留下的临时账号与自定义角色，保证租户用户数断言稳定。
	if _, err := migrationPool.Exec(ctx, `
		DELETE FROM user_roles WHERE user_id IN (
			SELECT id FROM users
			WHERE email LIKE 'bootstrap+%' OR email LIKE 'conflict+%' OR email LIKE 'pg-%'
		)
	`); err != nil {
		t.Fatalf("clean test user roles: %v", err)
	}
	if _, err := migrationPool.Exec(ctx, `
		DELETE FROM users
		WHERE email LIKE 'bootstrap+%' OR email LIKE 'conflict+%' OR email LIKE 'pg-%'
	`); err != nil {
		t.Fatalf("clean test users: %v", err)
	}
	if _, err := migrationPool.Exec(ctx, `
		DELETE FROM user_roles WHERE role_id IN (
			SELECT id FROM roles WHERE NOT is_system AND org_id IS NOT NULL AND id <> 'custom_sales_lead'
		);
		DELETE FROM roles WHERE NOT is_system AND org_id IS NOT NULL AND id <> 'custom_sales_lead'
	`); err != nil {
		t.Fatalf("clean test custom roles: %v", err)
	}

	return NewPostgres(appPool), appPool, ctx
}

func TestPostgresTenantIsolation(t *testing.T) {
	_, appPool, ctx := setupPostgres(t)

	countTenantUsers := func(orgID string) int {
		t.Helper()
		var count int
		err := db.WithTenant(ctx, appPool, orgID, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&count)
		})
		if err != nil {
			t.Fatalf("count users: %v", err)
		}
		return count
	}

	if got := countTenantUsers(testOrgID); got != 3 {
		t.Fatalf("demo org users = %d, want 3", got)
	}
	if got := countTenantUsers(testOtherOrg); got != 1 {
		t.Fatalf("other org users = %d, want 1", got)
	}

	var count int
	if err := appPool.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&count); err != nil {
		t.Fatalf("query without tenant context: %v", err)
	}
	if count != 0 {
		t.Fatalf("users without tenant context = %d, want 0", count)
	}
}

func TestPostgresInstallFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	user, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login lookup: %v", err)
	}
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte("demo1234")); err != nil {
		t.Fatalf("password hash mismatch: %v", err)
	}

	apps, err := st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list apps: %v", err)
	}
	if !slices.ContainsFunc(apps, func(app domain.App) bool { return app.ID == "bid-radar" && !app.Installed }) {
		t.Fatal("bid-radar missing from tenant catalog before install")
	}

	install, replayed, err := st.InstallApp(
		ctx, testOrgID, user.ID, "bid-radar", "1.0.0", "trace-pg-1", "idem-pg-1", "hash-pg-1",
		[]string{"bid.read"}, false,
	)
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if replayed || install.AppID != "bid-radar" {
		t.Fatalf("unexpected install: %+v replayed=%v", install, replayed)
	}

	replay, replayed, err := st.InstallApp(
		ctx, testOrgID, user.ID, "bid-radar", "1.0.0", "trace-pg-1", "idem-pg-1", "hash-pg-1",
		[]string{"bid.read"}, false,
	)
	if err != nil || !replayed || replay.ID != install.ID {
		t.Fatalf("expected idempotent replay, got %+v replayed=%v err=%v", replay, replayed, err)
	}

	_, _, err = st.InstallApp(
		ctx, testOrgID, user.ID, "bid-radar", "1.0.0", "trace-pg-1", "idem-pg-1", "hash-pg-2",
		[]string{"bid.read"}, false,
	)
	if !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("expected idempotency conflict, got %v", err)
	}

	grant, err := st.CreateGrant(ctx, testOrgID, user.ID, "bid-radar", "trace-pg-2", domainGrantRequest())
	if err != nil {
		t.Fatalf("create grant: %v", err)
	}
	if grant.SubjectID != testViewerID {
		t.Fatalf("unexpected grant: %+v", grant)
	}

	audit, err := st.ListAudit(ctx, testOrgID, domain.AuditFilter{Limit: 50, Offset: 0})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	if len(audit) < 2 || audit[0].Action != "app.grant" || audit[1].Action != "app.install" {
		t.Fatalf("unexpected audit order: %+v", audit)
	}

	if err := st.UninstallApp(ctx, testOrgID, user.ID, "bid-radar", "trace-pg-3"); err != nil {
		t.Fatalf("uninstall: %v", err)
	}

	apps, err = st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list apps after uninstall: %v", err)
	}
	for _, app := range apps {
		if app.ID == "bid-radar" && app.Installed {
			t.Fatalf("bid-radar should be uninstalled")
		}
	}

	reinstalled, replayed, err := st.InstallApp(
		ctx, testOrgID, user.ID, "bid-radar", "1.0.0", "trace-pg-4", "idem-pg-2", "hash-pg-3",
		[]string{"bid.read"}, false,
	)
	if err != nil {
		t.Fatalf("reinstall: %v", err)
	}
	if replayed || reinstalled.ID != install.ID || reinstalled.Status != "installed" {
		t.Fatalf("unexpected reinstall: %+v replayed=%v", reinstalled, replayed)
	}

	apps, err = st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list apps after reinstall: %v", err)
	}
	for _, app := range apps {
		if app.ID == "bid-radar" && !app.Installed {
			t.Fatalf("bid-radar should be reinstalled")
		}
	}
}

func domainGrantRequest() domain.GrantRequest {
	return domain.GrantRequest{
		SubjectType: "user",
		SubjectID:   testViewerID,
		Scopes:      []string{"bid.read"},
	}
}

func TestPostgresBidFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	now := time.Now().UTC()
	budget := int64(8_600_000)
	deadline := now.Add(48 * time.Hour)
	notice := domain.BidNotice{
		ID:          "test:test-bid-1",
		Source:      "test",
		ExternalID:  "test-bid-1",
		NoticeType:  "公开招标",
		Title:       "某市政务云 AI 中台建设项目",
		Buyer:       "某市大数据局",
		Region:      "浙江·杭州",
		BudgetYuan:  &budget,
		DeadlineAt:  &deadline,
		PublishedAt: now,
		URL:         "https://example.com/bid/1",
		Summary:     "数据治理与智能问答",
		Content:     "项目内容",
		RawHash:     "hash-1",
	}

	count, err := st.UpsertBidNotices(ctx, []domain.BidNotice{notice})
	if err != nil {
		t.Fatalf("upsert bids: %v", err)
	}
	if count != 1 {
		t.Fatalf("upserted = %d, want 1", count)
	}

	// 列表同步不应覆盖已抓取的详情字段。
	listOnly := notice
	listOnly.BudgetYuan = nil
	listOnly.DeadlineAt = nil
	listOnly.Content = ""
	listOnly.Summary = ""
	listOnly.RawHash = "hash-2"
	if _, err := st.UpsertBidNotices(ctx, []domain.BidNotice{listOnly}); err != nil {
		t.Fatalf("upsert list-only bid: %v", err)
	}

	got, err := st.GetBidNotice(ctx, notice.ID)
	if err != nil {
		t.Fatalf("get bid: %v", err)
	}
	if got.BudgetYuan == nil || *got.BudgetYuan != budget {
		t.Fatalf("budget = %v", got.BudgetYuan)
	}
	if got.Content != "项目内容" || got.Summary != "数据治理与智能问答" {
		t.Fatalf("detail fields lost: %+v", got)
	}

	notices, err := st.ListBidNotices(ctx, 50)
	if err != nil {
		t.Fatalf("list bids: %v", err)
	}
	found := false
	for _, item := range notices {
		if item.ID == notice.ID {
			found = true
		}
	}
	if !found {
		t.Fatalf("notice missing from list")
	}

	profile, err := st.GetBidProfile(ctx, testOrgID)
	if err != nil {
		t.Fatalf("get bid profile: %v", err)
	}
	if len(profile.Keywords) == 0 {
		t.Fatalf("seeded profile has no keywords")
	}

	follow, err := st.UpsertBidFollow(ctx, testOrgID, notice.ID, "following", "重点关注")
	if err != nil {
		t.Fatalf("follow bid: %v", err)
	}
	if follow.Status != "following" {
		t.Fatalf("follow status = %s", follow.Status)
	}

	follows, err := st.GetBidFollows(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list follows: %v", err)
	}
	if _, ok := follows[notice.ID]; !ok {
		t.Fatalf("follow missing from list")
	}
	otherFollows, err := st.GetBidFollows(ctx, testOtherOrg)
	if err != nil {
		t.Fatalf("other org follows: %v", err)
	}
	if len(otherFollows) != 0 {
		t.Fatalf("other org should not see follows: %+v", otherFollows)
	}

	if err := st.DeleteBidFollow(ctx, testOrgID, notice.ID); err != nil {
		t.Fatalf("unfollow: %v", err)
	}
	if err := st.DeleteBidFollow(ctx, testOrgID, notice.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second unfollow err = %v, want ErrNotFound", err)
	}
}

func TestPostgresApprovalFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	requester, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login lookup: %v", err)
	}

	approval, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-approval-1", domain.ApprovalCreate{
		Kind:      "opportunity_draft",
		Title:     "商机草稿：某市政务云 AI 中台建设项目",
		Summary:   "预算 860 万",
		Mode:      "any",
		Approvers: []string{testViewerID},
		Submit:    true,
		Payload:   map[string]any{"bidId": "demo:1"},
	})
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}
	if approval.Status != "pending" || len(approval.Steps) != 1 {
		t.Fatalf("unexpected approval: %+v", approval)
	}

	self, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-approval-self", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "自批测试",
		Mode:      "any",
		Approvers: []string{requester.ID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create self approval: %v", err)
	}
	if _, err := st.DecideApproval(
		ctx, testOrgID, self.ID, requester.ID, false, "approved", "同意", "trace-approval-self-2",
	); !errors.Is(err, ErrSelfApproval) {
		t.Fatalf("self approval err = %v, want ErrSelfApproval", err)
	}

	final, err := st.DecideApproval(
		ctx, testOrgID, approval.ID, testViewerID, false, "approved", "同意", "trace-approval-2",
	)
	if err != nil {
		t.Fatalf("final approve: %v", err)
	}
	if final.Status != "approved" {
		t.Fatalf("status = %s, want approved", final.Status)
	}
	if len(final.Events) < 1 {
		t.Fatalf("events = %d, want at least 1", len(final.Events))
	}

	detail, err := st.GetApproval(ctx, testOrgID, approval.ID)
	if err != nil {
		t.Fatalf("get approval: %v", err)
	}
	if detail.Payload["bidId"] != "demo:1" {
		t.Fatalf("payload lost: %+v", detail.Payload)
	}

	foreign, err := st.GetApproval(ctx, testOtherOrg, approval.ID)
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign approval err = %v, want ErrNotFound (got %+v)", err, foreign)
	}

	draft, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-approval-4", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "草稿",
		Mode:      "any",
		Approvers: []string{testViewerID},
	})
	if err != nil {
		t.Fatalf("create draft: %v", err)
	}
	submitted, err := st.SubmitApproval(ctx, testOrgID, draft.ID, requester.ID, "trace-approval-5")
	if err != nil {
		t.Fatalf("submit draft: %v", err)
	}
	if submitted.Status != "pending" {
		t.Fatalf("submit status = %s", submitted.Status)
	}
	cancelled, err := st.CancelApproval(ctx, testOrgID, draft.ID, requester.ID, "trace-approval-6")
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if cancelled.Status != "cancelled" {
		t.Fatalf("cancel status = %s", cancelled.Status)
	}
}

func TestPostgresDeckFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	created, err := st.CreateDeck(ctx, testOrgID, testUserID, "trace-deck-1", domain.DeckInput{
		Title: "Q1 汇报",
		Theme: "dark",
		Slides: []domain.DeckSlide{
			{ID: "s1", Title: "封面", Bullets: []string{"2027 规划"}, Layout: "cover"},
			{ID: "s2", Title: "关键数据", Bullets: []string{"营收增长 20%"}, Notes: "备注"},
		},
	})
	if err != nil {
		t.Fatalf("create deck: %v", err)
	}
	if created.Version != 1 || created.SlideCount != 2 || len(created.Slides) != 2 {
		t.Fatalf("unexpected deck: %+v", created)
	}

	got, err := st.GetDeck(ctx, testOrgID, created.ID)
	if err != nil {
		t.Fatalf("get deck: %v", err)
	}
	if got.Slides[0].Bullets[0] != "2027 规划" || got.Slides[1].Notes != "备注" {
		t.Fatalf("deck content lost: %+v", got)
	}

	updated, err := st.UpdateDeck(ctx, testOrgID, created.ID, testUserID, "trace-deck-2", domain.DeckInput{
		Title: "Q1 汇报 v2",
		Theme: "minimal",
		Slides: []domain.DeckSlide{
			{ID: "s1", Title: "封面", Bullets: []string{"2027 规划"}},
			{ID: "s2", Title: "关键数据", Bullets: []string{"营收增长 20%"}},
			{ID: "s3", Title: "下一步", Bullets: []string{"锁定 3 个重点商机"}},
		},
	})
	if err != nil {
		t.Fatalf("update deck: %v", err)
	}
	if updated.Version != 2 || updated.SlideCount != 3 || updated.Theme != "minimal" {
		t.Fatalf("unexpected updated deck: %+v", updated)
	}

	list, err := st.ListDecks(ctx, testOrgID, 10)
	if err != nil {
		t.Fatalf("list decks: %v", err)
	}
	if len(list) != 1 || list[0].SlideCount != 3 || list[0].Title != "Q1 汇报 v2" {
		t.Fatalf("unexpected deck list: %+v", list)
	}

	if _, err := st.GetDeck(ctx, testOtherOrg, created.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign deck err = %v, want ErrNotFound", err)
	}

	if _, err := st.UpdateDeck(ctx, testOtherOrg, created.ID, testUserID, "trace-deck-3", domain.DeckInput{
		Title: "hijack",
		Theme: "default",
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign update err = %v, want ErrNotFound", err)
	}

	audit, err := st.ListAudit(ctx, testOrgID, domain.AuditFilter{Limit: 10, Offset: 0})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	found := false
	for _, entry := range audit {
		if entry.Action == "deck.update" && entry.ResourceID == created.ID {
			found = true
		}
	}
	if !found {
		t.Fatalf("deck.update audit missing: %+v", audit)
	}
}

func TestPostgresBillingReserveMarksReplay(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	input := domain.ReservationInput{OrgID: testOrgID, RequestID: "reserve-replay", Model: "deos-fast"}
	first, err := st.Reserve(ctx, input)
	if err != nil || first.Replayed {
		t.Fatalf("first reserve = %+v, error = %v", first, err)
	}
	replay, err := st.Reserve(ctx, input)
	if err != nil || replay.ID != first.ID || !replay.Replayed {
		t.Fatalf("replay = %+v, first = %+v, error = %v", replay, first, err)
	}
}

func TestPostgresBillingConcurrentReserveSettle(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)

	wallet, _, err := st.TopUp(
		ctx, testOrgID, testUserID, "trace-topup", "topup-concurrency", "hash-topup", 1_000_000,
	)
	if err != nil {
		t.Fatalf("top up: %v", err)
	}
	if wallet.BalanceMicros != 1_000_000 || wallet.ReservedMicros != 0 {
		t.Fatalf("wallet after topup = %+v", wallet)
	}

	const workers = 1000
	const reservationMicros = 2000
	type result struct {
		requestID string
		ok        bool
		err       error
	}
	results := make([]result, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			requestID := fmt.Sprintf("req-%04d", i)
			_, reserveErr := st.Reserve(ctx, domain.ReservationInput{
				OrgID:        testOrgID,
				RequestID:    requestID,
				Model:        "deos-fast",
				AmountMicros: reservationMicros,
			})
			switch {
			case reserveErr == nil:
				results[i] = result{requestID: requestID, ok: true}
			case errors.Is(reserveErr, ErrInsufficientBalance):
				results[i] = result{err: reserveErr}
			default:
				results[i] = result{err: fmt.Errorf("unexpected reserve error: %w", reserveErr)}
			}
		}(i)
	}
	wg.Wait()

	successes := 0
	for _, result := range results {
		if result.err != nil && !errors.Is(result.err, ErrInsufficientBalance) {
			t.Fatalf("reserve error: %v", result.err)
		}
		if result.ok {
			successes++
		}
	}
	if successes != 500 {
		t.Fatalf("successful reserves = %d, want 500", successes)
	}

	wallet, err = st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("get wallet: %v", err)
	}
	if wallet.BalanceMicros != 1_000_000 || wallet.ReservedMicros != 1_000_000 || wallet.AvailableMicros != 0 {
		t.Fatalf("wallet after concurrent reserves = %+v", wallet)
	}

	settleErrs := make(chan error, successes)
	var settleWG sync.WaitGroup
	for _, result := range results {
		if !result.ok {
			continue
		}
		settleWG.Add(1)
		go func(requestID string) {
			defer settleWG.Done()
			if _, settleErr := st.Settle(ctx, domain.SettlementInput{
				OrgID:            testOrgID,
				RequestID:        requestID,
				ActualMicros:     1500,
				PromptTokens:     10,
				CompletionTokens: 5,
			}); settleErr != nil {
				settleErrs <- settleErr
			}
		}(result.requestID)
	}
	settleWG.Wait()
	close(settleErrs)
	for settleErr := range settleErrs {
		t.Fatalf("settle: %v", settleErr)
	}

	wallet, err = st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("get wallet: %v", err)
	}
	if wallet.BalanceMicros != 250_000 || wallet.ReservedMicros != 0 || wallet.AvailableMicros != 250_000 {
		t.Fatalf("wallet after settles = %+v", wallet)
	}

	var chargeSum int64
	var chargeCount int
	if err := db.WithTenant(ctx, appPool, testOrgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT COALESCE(SUM(amount_micros), 0), COUNT(*)
			FROM billing_ledger
			WHERE entry_type = 'charge'
		`).Scan(&chargeSum, &chargeCount)
	}); err != nil {
		t.Fatalf("sum charges: %v", err)
	}
	if chargeCount != 500 || chargeSum != -750_000 {
		t.Fatalf("charges = %d / %d micros, want 500 / -750000", chargeCount, chargeSum)
	}

	var rechargeSum int64
	if err := db.WithTenant(ctx, appPool, testOrgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT COALESCE(SUM(amount_micros), 0)
			FROM billing_ledger
			WHERE entry_type = 'recharge'
		`).Scan(&rechargeSum)
	}); err != nil {
		t.Fatalf("sum recharges: %v", err)
	}
	if rechargeSum+chargeSum != wallet.BalanceMicros {
		t.Fatalf("ledger sum %d does not match balance %d", rechargeSum+chargeSum, wallet.BalanceMicros)
	}
}

func TestPostgresBudgetConcurrencyAndSummary(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	if _, _, err := st.TopUp(
		ctx, testOrgID, testUserID, "trace-topup", "topup-budget", "hash-topup", 10_000_000,
	); err != nil {
		t.Fatalf("top up: %v", err)
	}
	if _, err := st.UpsertBudget(ctx, testOrgID, testUserID, "trace-budget", domain.BudgetInput{
		Scope: "tenant", LimitMicros: 100_000,
	}); err != nil {
		t.Fatalf("upsert budget: %v", err)
	}

	const workers = 1000
	const reservationMicros = 1000
	requestIDs := make([]string, workers)
	successes := make([]bool, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			requestID := fmt.Sprintf("budget-req-%04d", i)
			requestIDs[i] = requestID
			_, err := st.Reserve(ctx, domain.ReservationInput{
				OrgID: testOrgID, RequestID: requestID, Model: "deos-fast",
				AppID: "bid-radar", AgentID: "agent-1", RunID: "run-batch",
				AmountMicros: reservationMicros,
			})
			if err == nil {
				successes[i] = true
				return
			}
			if !errors.Is(err, ErrBudgetExceeded) {
				errs[i] = err
			}
		}(i)
	}
	wg.Wait()

	accepted := 0
	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("reserve %d: %v", i, errs[i])
		}
		if successes[i] {
			accepted++
		}
	}
	if accepted != 100 {
		t.Fatalf("accepted reserves = %d, want 100", accepted)
	}

	budgets, err := st.ListBudgets(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list budgets: %v", err)
	}
	if len(budgets) != 1 {
		t.Fatalf("budgets = %+v", budgets)
	}
	if budgets[0].ReservedMicros != 100_000 || budgets[0].SpentMicros != 0 || budgets[0].AvailableMicros != 0 {
		t.Fatalf("budget after reserves = %+v", budgets[0])
	}

	settleErrs := make(chan error, accepted)
	var settleWG sync.WaitGroup
	for i := 0; i < workers; i++ {
		if !successes[i] {
			continue
		}
		settleWG.Add(1)
		go func(requestID string) {
			defer settleWG.Done()
			if _, err := st.Settle(ctx, domain.SettlementInput{
				OrgID: testOrgID, RequestID: requestID, ActualMicros: 800,
				PromptTokens: 10, CompletionTokens: 5,
				Upstream: "mock", UpstreamModel: "mock-fast",
				UpstreamRequestID:  requestID,
				UpstreamCostMicros: 300, UpstreamCostKnown: true,
			}); err != nil {
				settleErrs <- err
			}
		}(requestIDs[i])
	}
	settleWG.Wait()
	close(settleErrs)
	for err := range settleErrs {
		t.Fatalf("settle: %v", err)
	}

	budgets, err = st.ListBudgets(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list budgets: %v", err)
	}
	if budgets[0].SpentMicros != 80_000 || budgets[0].ReservedMicros != 0 || budgets[0].AvailableMicros != 20_000 {
		t.Fatalf("budget after settles = %+v", budgets[0])
	}

	summary, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if summary.Month.SpendMicros != 80_000 || summary.Month.Requests != 100 {
		t.Fatalf("summary month = %+v", summary.Month)
	}
	if len(summary.ByModel) != 1 || summary.ByModel[0].Key != "deos-fast" || summary.ByModel[0].SpendMicros != 80_000 {
		t.Fatalf("summary by model = %+v", summary.ByModel)
	}
	if len(summary.ByApp) != 1 || summary.ByApp[0].Key != "bid-radar" || summary.ByApp[0].SpendMicros != 80_000 {
		t.Fatalf("summary by app = %+v", summary.ByApp)
	}
	if len(summary.ByAgent) != 1 || summary.ByAgent[0].Key != "agent-1" || summary.ByAgent[0].SpendMicros != 80_000 {
		t.Fatalf("summary by agent = %+v", summary.ByAgent)
	}
	if len(summary.ByRun) != 1 || summary.ByRun[0].Key != "run-batch" || summary.ByRun[0].SpendMicros != 80_000 {
		t.Fatalf("summary by run = %+v", summary.ByRun)
	}
	if len(summary.Daily) != 7 || summary.Daily[6].SpendMicros != 80_000 {
		t.Fatalf("summary daily = %+v", summary.Daily)
	}
	if summary.CostedSpendMicros != 80_000 || summary.UpstreamCostMicros != 30_000 ||
		summary.MarginMicros != 50_000 || summary.MarginPercent != 62.5 {
		t.Fatalf("summary margin = %+v", summary)
	}

	usage, err := st.UpstreamUsage(
		ctx, testOrgID, time.Now().UTC().Add(-time.Hour), time.Now().UTC().Add(time.Hour), true,
	)
	if err != nil {
		t.Fatalf("upstream usage: %v", err)
	}
	if len(usage) != 1 || usage[0].Upstream != "mock" || usage[0].UpstreamModel != "mock-fast" ||
		usage[0].Requests != 100 || usage[0].UpstreamCostMicros != 30_000 ||
		usage[0].CustomerCostMicros != 80_000 {
		t.Fatalf("upstream usage = %+v", usage)
	}

	const remainingWorkers = 25
	acceptedAfter := 0
	for i := 0; i < remainingWorkers; i++ {
		_, err := st.Reserve(ctx, domain.ReservationInput{
			OrgID: testOrgID, RequestID: fmt.Sprintf("budget-more-%02d", i), Model: "deos-fast",
			AmountMicros: reservationMicros,
		})
		switch {
		case err == nil:
			acceptedAfter++
		case errors.Is(err, ErrBudgetExceeded):
		default:
			t.Fatalf("reserve after budget spend: %v", err)
		}
	}
	if acceptedAfter != 20 {
		t.Fatalf("accepted after spend = %d, want 20", acceptedAfter)
	}
}

func TestPostgresAuditHashChain(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	user, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login lookup: %v", err)
	}
	if _, _, err := st.InstallApp(
		ctx, testOrgID, user.ID, "bid-radar", "1.0.0", "trace-audit-1", "idem-audit-1", "hash-audit-1",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install: %v", err)
	}
	if err := st.UninstallApp(ctx, testOrgID, user.ID, "bid-radar", "trace-audit-2"); err != nil {
		t.Fatalf("uninstall: %v", err)
	}

	verification, err := st.VerifyAudit(ctx, testOrgID)
	if err != nil {
		t.Fatalf("verify audit: %v", err)
	}
	if !verification.Valid || verification.Checked < 2 || verification.HeadHash == "" {
		t.Fatalf("verification = %+v", verification)
	}

	migrationPool := testdb.Owner(t)

	var firstID int64
	if err := migrationPool.QueryRow(ctx,
		`SELECT min(id) FROM audit_log WHERE org_id = $1`, testOrgID,
	).Scan(&firstID); err != nil {
		t.Fatalf("find first audit id: %v", err)
	}
	if _, err := migrationPool.Exec(ctx,
		`UPDATE audit_log SET action = 'tampered' WHERE id = $1`, firstID,
	); err != nil {
		t.Fatalf("tamper audit: %v", err)
	}

	verification, err = st.VerifyAudit(ctx, testOrgID)
	if err != nil {
		t.Fatalf("verify tampered audit: %v", err)
	}
	if verification.Valid || verification.BrokenID != firstID {
		t.Fatalf("verification = %+v, want broken id %d", verification, firstID)
	}
}

func TestPostgresApprovalPolicyOverride(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	requester, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login lookup: %v", err)
	}

	policy, err := st.GetApprovalPolicy(ctx, testOrgID, "payment")
	if err != nil {
		t.Fatalf("get default policy: %v", err)
	}
	if !policy.HighRisk || policy.Configured || policy.MinApprovers != 2 {
		t.Fatalf("default payment policy = %+v", policy)
	}
	if _, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-policy-1", domain.ApprovalCreate{
		Kind: "payment", Title: "默认高风险付款", Mode: "any",
		Approvers: []string{testViewerID}, Submit: true,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("default payment err = %v, want ErrValidation", err)
	}

	if _, err := st.UpsertApprovalPolicy(
		ctx, testOrgID, requester.ID, "trace-pg-policy-2",
		domain.ApprovalPolicy{Kind: "payment", HighRisk: false, MinApprovers: 0},
	); err != nil {
		t.Fatalf("disable payment: %v", err)
	}
	policy, err = st.GetApprovalPolicy(ctx, testOrgID, "payment")
	if err != nil {
		t.Fatalf("get payment policy: %v", err)
	}
	if policy.HighRisk || !policy.Configured {
		t.Fatalf("payment override = %+v", policy)
	}
	if _, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-policy-3", domain.ApprovalCreate{
		Kind: "payment", Title: "关闭双人付款", Mode: "any",
		Approvers: []string{testViewerID}, Submit: true,
	}); err != nil {
		t.Fatalf("disabled payment single approver: %v", err)
	}

	if _, err := st.UpsertApprovalPolicy(
		ctx, testOrgID, requester.ID, "trace-pg-policy-4",
		domain.ApprovalPolicy{Kind: "general", HighRisk: true, MinApprovers: 2},
	); err != nil {
		t.Fatalf("enable general: %v", err)
	}
	if _, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-policy-5", domain.ApprovalCreate{
		Kind: "general", Title: "单审批通用", Mode: "any",
		Approvers: []string{testViewerID}, Submit: true,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("general policy err = %v, want ErrValidation", err)
	}

	policies, err := st.ListApprovalPolicies(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list policies: %v", err)
	}
	configured := 0
	for _, item := range policies {
		if item.Configured {
			configured++
		}
	}
	if configured != 2 {
		t.Fatalf("configured = %d, want 2: %+v", configured, policies)
	}
}

func TestPostgresAuditAnchor(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	user, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login lookup: %v", err)
	}
	if _, _, err := st.InstallApp(
		ctx, testOrgID, user.ID, "bid-radar", "1.0.0", "trace-pg-anchor-1", "idem-pg-anchor-1", "hash-pg-anchor-1",
		[]string{"bid.read"}, false,
	); err != nil {
		t.Fatalf("install: %v", err)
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
	if anchor.LatestAt == nil || anchor.HeadHash == "" {
		t.Fatalf("unexpected anchor: %+v", anchor)
	}

	empty, err := st.AuditAnchor(ctx, testOtherOrg)
	if err != nil {
		t.Fatalf("other org anchor: %v", err)
	}
	if empty.EntryCount != 0 || empty.HeadHash != "" || empty.LatestAt != nil {
		t.Fatalf("empty anchor = %+v", empty)
	}
}

func TestPostgresAppMarket(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	detail, err := st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail: %v", err)
	}
	if detail.Tagline == "" || len(detail.Versions) < 2 || len(detail.Highlights) < 3 {
		t.Fatalf("detail incomplete: %+v", detail)
	}
	if detail.Installed || detail.RatingCount != 0 {
		t.Fatalf("unexpected initial detail: %+v", detail)
	}

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-market-1", "idem-market-1", "hash-market-1",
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

	if _, err := st.UpgradeApp(ctx, testOrgID, testUserID, "bid-radar", "trace-market-2", []string{"bid.read", "bid.export"}); err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	detail, err = st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail after upgrade: %v", err)
	}
	if detail.Version != "1.1.0" || detail.UpdateAvailable {
		t.Fatalf("upgrade not reflected: %+v", detail)
	}
	if _, err := st.UpgradeApp(ctx, testOrgID, testUserID, "bid-radar", "trace-market-3", nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("second upgrade err = %v, want ErrConflict", err)
	}

	if _, err := st.CreateAppReview(ctx, testOrgID, testViewerID, "bid-radar", "trace-market-4", 4, "不错"); err != nil {
		t.Fatalf("review: %v", err)
	}
	if _, err := st.CreateAppReview(ctx, testOrgID, testViewerID, "bid-radar", "trace-market-5", 5, "很好"); err != nil {
		t.Fatalf("review update: %v", err)
	}
	detail, err = st.GetAppDetail(ctx, testOrgID, "bid-radar")
	if err != nil {
		t.Fatalf("detail after review: %v", err)
	}
	if detail.RatingCount != 1 || detail.RatingAvg != 5 || len(detail.Reviews) != 1 {
		t.Fatalf("review upsert = %+v", detail)
	}

	trial, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "deck", "1.0.0", "trace-market-6", "idem-market-6", "hash-market-6",
		[]string{"deck.read"}, false,
	)
	if err != nil {
		t.Fatalf("install trial app: %v", err)
	}
	if trial.Plan != "trial" || trial.TrialEndsAt == nil {
		t.Fatalf("trial install = %+v", trial)
	}

	if _, err := st.GetAppDetail(ctx, testOtherOrg, "unknown-app"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown app err = %v, want ErrNotFound", err)
	}
}

func TestPostgresAppSubscriptionBilling(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	if _, _, err := st.TopUp(
		ctx, testOrgID, testUserID, "trace-sub-topup", "idem-sub-topup", "hash-sub-topup", 300_000_000,
	); err != nil {
		t.Fatalf("top up: %v", err)
	}

	install, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "copilot", "1.0.0", "trace-sub-1", "idem-sub-1", "hash-sub-1",
		[]string{"ai.invoke"}, true,
	)
	if err != nil {
		t.Fatalf("subscribe install: %v", err)
	}
	if install.SubscriptionStatus != "active" || install.CurrentPeriodEnd == nil {
		t.Fatalf("unexpected subscription install: %+v", install)
	}
	wallet, err := st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("wallet: %v", err)
	}
	if wallet.BalanceMicros != 201_000_000 {
		t.Fatalf("wallet after subscribe = %+v", wallet)
	}

	ledger, err := st.ListLedger(ctx, testOrgID, 20, 0)
	if err != nil {
		t.Fatalf("ledger: %v", err)
	}
	var appCharge *domain.LedgerEntry
	for i := range ledger {
		if ledger[i].EntryType == "charge" && ledger[i].AppID == "copilot" {
			appCharge = &ledger[i]
			break
		}
	}
	if appCharge == nil || appCharge.AmountMicros != -99_000_000 || appCharge.BalanceAfterMicros != 201_000_000 {
		t.Fatalf("app charge ledger = %+v", appCharge)
	}

	repeat, err := st.SubscribeApp(ctx, testOrgID, testUserID, "copilot", "trace-sub-2")
	if err != nil {
		t.Fatalf("repeat subscribe: %v", err)
	}
	if repeat.CurrentPeriodEnd == nil || !repeat.CurrentPeriodEnd.Equal(*install.CurrentPeriodEnd) {
		t.Fatalf("repeat subscribe changed period")
	}
	wallet, _ = st.GetWallet(ctx, testOrgID)
	if wallet.BalanceMicros != 201_000_000 {
		t.Fatalf("repeat subscribe charged again: %+v", wallet)
	}

	canceled, err := st.CancelAppSubscription(ctx, testOrgID, testUserID, "copilot", "trace-sub-3")
	if err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if canceled.SubscriptionStatus != "canceled" {
		t.Fatalf("cancel status = %s", canceled.SubscriptionStatus)
	}

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "ai-governance", "1.0.0", "trace-sub-4", "idem-sub-4", "hash-sub-4",
		[]string{"model.read"}, true,
	); !errors.Is(err, ErrInsufficientBalance) {
		t.Fatalf("expected insufficient balance, got %v", err)
	}
	if _, err := st.GetAppDetail(ctx, testOrgID, "ai-governance"); err != nil {
		t.Fatalf("detail after failed install: %v", err)
	}

	trial, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "deck", "1.0.0", "trace-sub-5", "idem-sub-5", "hash-sub-5",
		[]string{"deck.read"}, false,
	)
	if err != nil {
		t.Fatalf("trial install: %v", err)
	}
	if trial.SubscriptionStatus != "trialing" || trial.CurrentPeriodEnd == nil {
		t.Fatalf("trial install = %+v", trial)
	}

	detail, err := st.GetAppDetail(ctx, testOrgID, "copilot")
	if err != nil {
		t.Fatalf("detail: %v", err)
	}
	if detail.SubscriptionStatus != "canceled" || detail.CurrentPeriodEnd == nil {
		t.Fatalf("detail subscription = %+v", detail)
	}
}

func TestPostgresAppRefund(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	if _, _, err := st.TopUp(
		ctx, testOrgID, testUserID, "trace-refund-topup", "idem-refund-topup", "hash-refund-topup", 100_000_000,
	); err != nil {
		t.Fatalf("top up: %v", err)
	}
	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "copilot", "1.0.0", "trace-refund-1", "idem-refund-1", "hash-refund-1",
		[]string{"ai.invoke"}, true,
	); err != nil {
		t.Fatalf("subscribe install: %v", err)
	}
	wallet, err := st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("wallet after subscribe: %v", err)
	}
	if wallet.BalanceMicros != 1_000_000 {
		t.Fatalf("wallet after subscribe = %+v", wallet)
	}

	refunded, err := st.RefundAppSubscription(ctx, testOrgID, testUserID, "copilot", "trace-refund-2")
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if refunded.SubscriptionStatus != "expired" || refunded.CurrentPeriodEnd == nil {
		t.Fatalf("refunded install = %+v", refunded)
	}
	if refunded.CurrentPeriodEnd.After(time.Now().Add(2 * time.Second)) {
		t.Fatalf("refund should end subscription now, end=%s", refunded.CurrentPeriodEnd)
	}

	wallet, err = st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("wallet after refund: %v", err)
	}
	// 按剩余时间比例退款，刚订阅时应接近全额 ¥99，允许秒级误差。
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
	if refundEntry.BalanceAfterMicros != wallet.BalanceMicros {
		t.Fatalf("refund ledger balance = %d, wallet = %d", refundEntry.BalanceAfterMicros, wallet.BalanceMicros)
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

func TestPostgresPlatformAppStatus(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	platformOrgID := "00000000-0000-0000-0000-000000000020"
	platformUserID := "00000000-0000-0000-0000-000000000020"

	apps, err := st.ListPlatformApps(ctx)
	if err != nil {
		t.Fatalf("list platform apps: %v", err)
	}
	isBidRadar := func(app domain.App) bool { return app.ID == "bid-radar" }
	if !slices.ContainsFunc(apps, isBidRadar) {
		t.Fatal("bid-radar missing from platform catalog")
	}

	if _, err := st.SetAppStatus(ctx, platformOrgID, platformUserID, "bid-radar", "hidden", "trace-status-1"); err != nil {
		t.Fatalf("hide app: %v", err)
	}
	tenantApps, err := st.ListApps(ctx, testOrgID)
	if err != nil {
		t.Fatalf("tenant apps: %v", err)
	}
	if slices.ContainsFunc(tenantApps, isBidRadar) {
		t.Fatal("hidden bid-radar is visible in tenant catalog")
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
	if !slices.ContainsFunc(tenantApps, isBidRadar) {
		t.Fatal("published bid-radar missing from tenant catalog")
	}

	verification, err := st.VerifyAudit(ctx, platformOrgID)
	if err != nil {
		t.Fatalf("verify platform audit: %v", err)
	}
	if !verification.Valid || verification.Checked != 2 {
		t.Fatalf("platform audit chain = %+v", verification)
	}
}
