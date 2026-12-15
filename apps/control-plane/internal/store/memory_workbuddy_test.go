package store

import (
	"context"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryLeaseRequeuesExpiredTask(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if err := st.CreateWorkBuddyPairingCode(ctx, testOrgID, testUserID, "code-hash", time.Now().Add(time.Minute)); err != nil {
		t.Fatalf("create pairing code: %v", err)
	}
	device, err := st.ConsumeWorkBuddyPairingCode(ctx, domain.WorkBuddyPairInput{
		CodeHash: "code-hash", Name: "重连设备", TokenHash: "token-hash", TokenPrefix: "wb_test12",
	})
	if err != nil {
		t.Fatalf("consume pairing code: %v", err)
	}

	task, err := st.CreateWorkBuddyTask(ctx, testOrgID, testUserID, domain.WorkBuddyTaskInput{
		DeviceID: device.ID, Kind: "browser.open", Input: []byte(`{"url":"https://example.com"}`),
	})
	if err != nil {
		t.Fatalf("create task: %v", err)
	}

	// 首次领取后租约立即过期，模拟设备断线。
	leased, found, err := st.LeaseWorkBuddyTask(ctx, testOrgID, device.ID, time.Nanosecond)
	if err != nil || !found || leased.ID != task.ID {
		t.Fatalf("first lease = %+v found=%v err=%v", leased, found, err)
	}
	time.Sleep(2 * time.Millisecond)

	// 第二次领取应把过期任务退回队列并重新租约，attempts 递增。
	again, found, err := st.LeaseWorkBuddyTask(ctx, testOrgID, device.ID, time.Minute)
	if err != nil || !found || again.ID != task.ID || again.Attempts != 2 {
		t.Fatalf("reconnect lease = %+v found=%v err=%v", again, found, err)
	}
}
