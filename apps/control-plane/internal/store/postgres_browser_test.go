package store

import (
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

func TestPostgresBrowserSessionLifecycle(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	now := time.Now().UTC()

	// 复用 WorkBuddy 配对流程建一台设备。
	if err := st.CreateWorkBuddyPairingCode(ctx, testOrgID, testUserID, "browser-pair-1", now.Add(time.Minute)); err != nil {
		t.Fatalf("create pairing code: %v", err)
	}
	device, err := st.ConsumeWorkBuddyPairingCode(ctx, domain.WorkBuddyPairInput{
		CodeHash: "browser-pair-1", Name: "浏览器 PG", Platform: "macOS",
		Capabilities: []byte(`{"features":["browser.cdp"]}`),
		TokenHash:    "browser-device-token-1", TokenPrefix: "wb_browse",
	})
	if err != nil {
		t.Fatalf("consume pairing code: %v", err)
	}

	session, err := st.CreateBrowserSession(ctx, testOrgID, testUserID, domain.BrowserSessionInput{
		DeviceID: device.ID, CurrentURL: "https://example.com",
		Viewport: []byte(`{"width":1440,"height":900}`),
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if session.Status != domain.BrowserSessionCreating || session.TaskID != "" {
		t.Fatalf("session = %+v", session)
	}

	reported, err := st.ReportBrowserSession(ctx, testOrgID, device.ID, session.ID, domain.BrowserSessionReport{
		Status:      domain.BrowserSessionActive,
		CDPEndpoint: "http://127.0.0.1:9222",
		WSURL:       "ws://127.0.0.1:9222/devtools/browser/x",
		CurrentURL:  "https://example.com/login",
		Title:       "登录页",
		Viewport:    []byte(`{"width":1280,"height":800}`),
	})
	if err != nil {
		t.Fatalf("report session: %v", err)
	}
	if reported.Status != domain.BrowserSessionActive || reported.Title != "登录页" ||
		reported.CDPEndpoint != "http://127.0.0.1:9222" {
		t.Fatalf("reported = %+v", reported)
	}

	// 其他设备不能上报本会话。
	if _, err := st.ReportBrowserSession(ctx, testOrgID, testViewerID, session.ID, domain.BrowserSessionReport{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross device report err = %v, want ErrNotFound", err)
	}
	// 非法状态直接拒绝。
	if _, err := st.ReportBrowserSession(ctx, testOrgID, device.ID, session.ID, domain.BrowserSessionReport{
		Status: "bogus",
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid status err = %v, want ErrValidation", err)
	}

	// 租户隔离：其他租户看不到会话。
	if _, err := st.GetBrowserSession(ctx, testOtherOrg, session.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross org get err = %v, want ErrNotFound", err)
	}
	if items, err := st.ListBrowserSessions(ctx, testOtherOrg, "", 0); err != nil || len(items) != 0 {
		t.Fatalf("cross org list = %d err=%v", len(items), err)
	}
	// 按设备过滤能查到。
	if items, err := st.ListBrowserSessions(ctx, testOrgID, device.ID, 10); err != nil || len(items) != 1 {
		t.Fatalf("device list = %d err=%v", len(items), err)
	}

	// 真人接管期间设备上报 active 被忽略。
	taken, err := st.TakeoverBrowserSession(ctx, testOrgID, session.ID, testViewerID, true)
	if err != nil || taken.Status != domain.BrowserSessionTakenOver || taken.TakeoverBy != testViewerID {
		t.Fatalf("takeover = %+v err=%v", taken, err)
	}
	ignored, err := st.ReportBrowserSession(ctx, testOrgID, device.ID, session.ID, domain.BrowserSessionReport{
		Status: domain.BrowserSessionActive, CurrentURL: "https://example.com/step2",
	})
	if err != nil || ignored.Status != domain.BrowserSessionTakenOver ||
		ignored.CurrentURL != "https://example.com/step2" {
		t.Fatalf("report during takeover = %+v err=%v", ignored, err)
	}

	// 释放后恢复 active。
	released, err := st.TakeoverBrowserSession(ctx, testOrgID, session.ID, testViewerID, false)
	if err != nil || released.Status != domain.BrowserSessionActive || released.TakeoverBy != "" {
		t.Fatalf("release = %+v err=%v", released, err)
	}

	// 关闭落库并写审计，重复关闭幂等。
	closed, err := st.CloseBrowserSession(ctx, testOrgID, session.ID, testUserID, "trace-browser-pg", "")
	if err != nil || closed.Status != domain.BrowserSessionClosed || closed.ClosedAt == nil {
		t.Fatalf("close = %+v err=%v", closed, err)
	}
	if repeat, err := st.CloseBrowserSession(ctx, testOrgID, session.ID, testUserID, "trace-browser-pg", ""); err != nil ||
		repeat.Status != domain.BrowserSessionClosed {
		t.Fatalf("repeat close = %+v err=%v", repeat, err)
	}

	var auditCount int
	if err := db.WithTenant(ctx, st.pool, testOrgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT count(*) FROM audit_log WHERE action = 'browser.session.close'
		`).Scan(&auditCount)
	}); err != nil {
		t.Fatalf("count audit: %v", err)
	}
	if auditCount != 2 {
		t.Fatalf("close audit count = %d, want 2", auditCount)
	}

	// 已撤销设备不能创建新会话。
	if err := st.RevokeWorkBuddyDevice(ctx, testOrgID, device.ID, testUserID, "trace"); err != nil {
		t.Fatalf("revoke device: %v", err)
	}
	if _, err := st.CreateBrowserSession(ctx, testOrgID, testUserID, domain.BrowserSessionInput{
		DeviceID: device.ID,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("create on revoked device err = %v, want ErrNotFound", err)
	}
}
