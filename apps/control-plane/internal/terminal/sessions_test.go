package terminal

import (
	"testing"
	"time"
)

func TestTerminalSessionClaimOnce(t *testing.T) {
	hub := NewHub()
	created, err := hub.Create(CreateInput{
		OrgID: "org", WorkspaceID: "ws", UserID: "user", WorkloadID: "wl", Generation: 2,
		TTL: time.Minute,
	})
	if err != nil || created.Token == "" {
		t.Fatalf("create: %+v %v", created, err)
	}
	first, err := hub.ClaimByToken(created.ID, created.Token, nil)
	if err != nil || first.Status != StatusConnected {
		t.Fatalf("claim: %+v %v", first, err)
	}
	if _, err := hub.ClaimByToken(created.ID, created.Token, nil); err != ErrConflict {
		t.Fatalf("second claim err=%v", err)
	}
	again, err := hub.Create(CreateInput{
		OrgID: "org", WorkspaceID: "ws", UserID: "user", WorkloadID: "wl", Generation: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	closed, err := hub.Get(created.ID, "org", "user")
	if err != nil || closed.Status != StatusClosed {
		t.Fatalf("replaced session should close: %+v %v", closed, err)
	}
	if _, err := hub.ClaimByToken(again.ID, "bad", nil); err != ErrForbidden {
		t.Fatalf("bad token err=%v", err)
	}
}
