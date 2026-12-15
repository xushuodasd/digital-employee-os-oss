package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

// newBrowserTestDevice 建一台 active 设备，用于浏览器会话测试。
func newBrowserTestDevice(t *testing.T, st *Memory) domain.WorkBuddyDevice {
	t.Helper()
	ctx := context.Background()
	if err := st.CreateWorkBuddyPairingCode(ctx, testOrgID, testUserID, "browser-code", time.Now().Add(time.Minute)); err != nil {
		t.Fatalf("create pairing code: %v", err)
	}
	device, err := st.ConsumeWorkBuddyPairingCode(ctx, domain.WorkBuddyPairInput{
		CodeHash: "browser-code", Name: "浏览器设备", TokenHash: "browser-token", TokenPrefix: "wb_brows",
	})
	if err != nil {
		t.Fatalf("consume pairing code: %v", err)
	}
	return device
}

func TestMemoryBrowserSessionLifecycle(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	device := newBrowserTestDevice(t, st)

	session, err := st.CreateBrowserSession(ctx, testOrgID, testUserID, domain.BrowserSessionInput{
		DeviceID: device.ID, CurrentURL: "https://example.com",
	})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	if session.Status != domain.BrowserSessionCreating {
		t.Fatalf("initial status = %q, want creating", session.Status)
	}

	// 设备上报 CDP 端点即代表浏览器就绪。
	reported, err := st.ReportBrowserSession(ctx, testOrgID, device.ID, session.ID, domain.BrowserSessionReport{
		Status:      domain.BrowserSessionActive,
		CDPEndpoint: "http://127.0.0.1:9222",
		WSURL:       "ws://127.0.0.1:9222/devtools/browser/abc",
		CurrentURL:  "https://example.com/login",
		Title:       "Example",
		Viewport:    []byte(`{"width":1280,"height":800}`),
	})
	if err != nil {
		t.Fatalf("report session: %v", err)
	}
	if reported.Status != domain.BrowserSessionActive || reported.CDPEndpoint == "" {
		t.Fatalf("reported = %+v", reported)
	}

	// 非本设备的租户上报必须被拒绝。
	if _, err := st.ReportBrowserSession(ctx, testOrgID, "other-device", session.ID, domain.BrowserSessionReport{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross device report err = %v, want ErrNotFound", err)
	}

	// 真人接管后，设备把状态改回 active 的尝试被忽略。
	taken, err := st.TakeoverBrowserSession(ctx, testOrgID, session.ID, testUserID, true)
	if err != nil || taken.Status != domain.BrowserSessionTakenOver || taken.TakeoverBy != testUserID {
		t.Fatalf("takeover = %+v err=%v", taken, err)
	}
	still := mustReportStatus(t, st, ctx, device.ID, session.ID, domain.BrowserSessionActive)
	if still.Status != domain.BrowserSessionTakenOver {
		t.Fatalf("status after takeover report = %q, want taken_over", still.Status)
	}
	// 重复接管保持幂等。
	if again, err := st.TakeoverBrowserSession(ctx, testOrgID, session.ID, testUserID, true); err != nil || again.Status != domain.BrowserSessionTakenOver {
		t.Fatalf("repeat takeover = %+v err=%v", again, err)
	}

	// 释放后恢复 active，AI 可以继续下发动作。
	released, err := st.TakeoverBrowserSession(ctx, testOrgID, session.ID, testUserID, false)
	if err != nil || released.Status != domain.BrowserSessionActive || released.TakeoverBy != "" {
		t.Fatalf("release = %+v err=%v", released, err)
	}

	// 关闭后不可再上报，且关闭幂等。
	closed, err := st.CloseBrowserSession(ctx, testOrgID, session.ID, testUserID, "trace-browser-1", "")
	if err != nil || closed.Status != domain.BrowserSessionClosed || closed.ClosedAt == nil {
		t.Fatalf("close = %+v err=%v", closed, err)
	}
	if repeat, err := st.CloseBrowserSession(ctx, testOrgID, session.ID, testUserID, "trace-browser-2", ""); err != nil || repeat.Status != domain.BrowserSessionClosed {
		t.Fatalf("repeat close = %+v err=%v", repeat, err)
	}
	if _, err := st.ReportBrowserSession(ctx, testOrgID, device.ID, session.ID, domain.BrowserSessionReport{
		Status: domain.BrowserSessionActive,
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("report after close err = %v, want ErrConflict", err)
	}
	if _, err := st.TakeoverBrowserSession(ctx, testOrgID, session.ID, testUserID, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("takeover after close err = %v, want ErrConflict", err)
	}
}

func mustReportStatus(
	t *testing.T,
	st *Memory,
	ctx context.Context,
	deviceID, sessionID, status string,
) domain.BrowserSession {
	t.Helper()
	session, err := st.ReportBrowserSession(ctx, testOrgID, deviceID, sessionID, domain.BrowserSessionReport{Status: status})
	if err != nil {
		t.Fatalf("report status %s: %v", status, err)
	}
	return session
}

func TestMemoryBrowserSessionIsolation(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	device := newBrowserTestDevice(t, st)

	session, err := st.CreateBrowserSession(ctx, testOrgID, testUserID, domain.BrowserSessionInput{DeviceID: device.ID})
	if err != nil {
		t.Fatalf("create session: %v", err)
	}

	// 其他租户读不到、接管不了也关不掉。
	if _, err := st.GetBrowserSession(ctx, testOtherOrg, session.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross org get err = %v, want ErrNotFound", err)
	}
	if _, err := st.TakeoverBrowserSession(ctx, testOtherOrg, session.ID, testUserID, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross org takeover err = %v, want ErrNotFound", err)
	}
	if _, err := st.CloseBrowserSession(ctx, testOtherOrg, session.ID, testUserID, "trace", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross org close err = %v, want ErrNotFound", err)
	}
	if items, err := st.ListBrowserSessions(ctx, testOtherOrg, "", 0); err != nil || len(items) != 0 {
		t.Fatalf("cross org list = %d err=%v", len(items), err)
	}

	// 已撤销设备不能开新会话。
	if err := st.RevokeWorkBuddyDevice(ctx, testOrgID, device.ID, testUserID, "trace"); err != nil {
		t.Fatalf("revoke device: %v", err)
	}
	if _, err := st.CreateBrowserSession(ctx, testOrgID, testUserID, domain.BrowserSessionInput{DeviceID: device.ID}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("create on revoked device err = %v, want ErrNotFound", err)
	}
}
