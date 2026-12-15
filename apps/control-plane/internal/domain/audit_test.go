package domain

import (
	"testing"
	"time"
)

func TestAuditHashDeterministic(t *testing.T) {
	created := time.Date(2026, 11, 25, 10, 0, 0, 123456000, time.UTC)
	first := AuditHash("prev", "org-1", "user-1", "app.install", "app", "bid-radar", "hash", "trace-1", created)
	second := AuditHash("prev", "org-1", "user-1", "app.install", "app", "bid-radar", "hash", "trace-1", created)
	if first == "" || first != second {
		t.Fatalf("hash not deterministic: %q vs %q", first, second)
	}
	if first == AuditHash("prev2", "org-1", "user-1", "app.install", "app", "bid-radar", "hash", "trace-1", created) {
		t.Fatal("previous hash should change the result")
	}
	if first == AuditHash("prev", "org-1", "user-1", "app.uninstall", "app", "bid-radar", "hash", "trace-1", created) {
		t.Fatal("action should change the result")
	}
}
