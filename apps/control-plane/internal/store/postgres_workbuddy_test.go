package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresWorkBuddyPairingTaskFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	now := time.Now().UTC()

	if err := st.CreateWorkBuddyPairingCode(ctx, testOrgID, testUserID, "pair-hash-1", now.Add(time.Minute)); err != nil {
		t.Fatalf("create pairing code: %v", err)
	}
	device, err := st.ConsumeWorkBuddyPairingCode(ctx, domain.WorkBuddyPairInput{
		CodeHash:     "pair-hash-1",
		Name:         "WorkBuddy PG",
		Platform:     "macOS",
		AppVersion:   "0.1.0",
		Capabilities: []byte(`{"browsers":["chrome"]}`),
		TokenHash:    "device-token-hash-1",
		TokenPrefix:  "wb_abcdef",
	})
	if err != nil {
		t.Fatalf("consume pairing code: %v", err)
	}
	if device.OrgID != testOrgID || device.Status != domain.WorkBuddyDeviceActive {
		t.Fatalf("device = %+v", device)
	}

	// 配对码只能消费一次。
	if _, err := st.ConsumeWorkBuddyPairingCode(ctx, domain.WorkBuddyPairInput{
		CodeHash: "pair-hash-1", Name: "重复", TokenHash: "device-token-hash-2", TokenPrefix: "wb_xxxxxx",
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replay pairing = %v, want ErrNotFound", err)
	}

	principal, err := st.ResolveWorkBuddyDevice(ctx, "device-token-hash-1")
	if err != nil || principal.DeviceID != device.ID || principal.OrgID != testOrgID {
		t.Fatalf("resolve device = %+v err=%v", principal, err)
	}

	updated, err := st.UpdateWorkBuddyCapabilities(ctx, testOrgID, device.ID, "0.1.1", []byte(`{"browsers":["safari"]}`))
	if err != nil || !strings.Contains(string(updated.Capabilities), "safari") {
		t.Fatalf("update capabilities = %+v err=%v", updated, err)
	}

	heartbeat, err := st.HeartbeatWorkBuddyDevice(ctx, testOrgID, device.ID)
	if err != nil || heartbeat.ServerTime.IsZero() {
		t.Fatalf("heartbeat = %+v err=%v", heartbeat, err)
	}

	task, err := st.CreateWorkBuddyTask(ctx, testOrgID, testUserID, domain.WorkBuddyTaskInput{
		DeviceID: device.ID,
		Kind:     "browser.open",
		Input:    []byte(`{"url":"https://example.com"}`),
	})
	if err != nil || task.Status != domain.WorkBuddyTaskQueued {
		t.Fatalf("create task = %+v err=%v", task, err)
	}

	leased, found, err := st.LeaseWorkBuddyTask(ctx, testOrgID, device.ID, time.Minute)
	if err != nil || !found || leased.ID != task.ID || leased.Status != domain.WorkBuddyTaskRunning {
		t.Fatalf("lease task = %+v found=%v err=%v", leased, found, err)
	}

	events := []domain.WorkBuddyTaskEventInput{
		{Seq: 1, Type: "task.started", Data: []byte(`{"step":1}`)},
		{Seq: 2, Type: "browser.opened", Data: []byte(`{"title":"Example"}`)},
	}
	lastSeq, accepted, err := st.AppendWorkBuddyTaskEvents(ctx, testOrgID, device.ID, task.ID, events)
	if err != nil || lastSeq != 2 || accepted != 2 {
		t.Fatalf("append events lastSeq=%d accepted=%d err=%v", lastSeq, accepted, err)
	}
	if _, accepted, err = st.AppendWorkBuddyTaskEvents(ctx, testOrgID, device.ID, task.ID, events); err != nil || accepted != 0 {
		t.Fatalf("append replay accepted=%d err=%v", accepted, err)
	}

	catchup, err := st.ListWorkBuddyTaskEvents(ctx, testOrgID, task.ID, 1, 10)
	if err != nil || len(catchup) != 1 || catchup[0].Seq != 2 {
		t.Fatalf("catchup events = %+v err=%v", catchup, err)
	}

	completed, err := st.CompleteWorkBuddyTask(ctx, testOrgID, device.ID, task.ID, domain.WorkBuddyTaskSucceeded, "", []byte(`{"title":"Example"}`))
	if err != nil || completed.Status != domain.WorkBuddyTaskSucceeded || completed.FinishedAt == nil {
		t.Fatalf("complete task = %+v err=%v", completed, err)
	}
	if replay, err := st.CompleteWorkBuddyTask(ctx, testOrgID, device.ID, task.ID, domain.WorkBuddyTaskFailed, "late", nil); err != nil || replay.Status != domain.WorkBuddyTaskSucceeded {
		t.Fatalf("complete replay = %+v err=%v", replay, err)
	}

	if err := st.RevokeWorkBuddyDevice(ctx, testOrgID, device.ID, testUserID, "trace-wb"); err != nil {
		t.Fatalf("revoke device: %v", err)
	}
	if _, err := st.ResolveWorkBuddyDevice(ctx, "device-token-hash-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("resolve revoked = %v, want ErrNotFound", err)
	}
}
