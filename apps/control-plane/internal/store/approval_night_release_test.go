package store

import (
	"context"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func nightReleaseApprovalCreate(sourceID string, quantity int) domain.ApprovalCreate {
	return domain.ApprovalCreate{
		Kind:       domain.ApprovalKindNightRelease,
		Title:      "夜间放行草稿 " + sourceID,
		Summary:    "仅登记本地演练，不执行外部作业。",
		Mode:       "any",
		SourceType: domain.ApprovalSourceTypeNightShipment,
		SourceID:   sourceID,
		Payload:    nightReleaseApprovalPayload(sourceID, quantity),
		Approvers:  []string{testViewerID},
		Submit:     true,
	}
}

func nightReleaseApprovalPayload(sourceID string, quantity int) map[string]any {
	return map[string]any{
		"schema":     1,
		"draftId":    sourceID,
		"fixtureId":  "fixture-night-2026-12-04",
		"sourceId":   "NIGHT-WMS-01",
		"eventId":    "NIGHT-EVT-01",
		"receivedAt": "2026-12-04T22:00",
		"lines": []any{
			map[string]any{"sku": "SKU-COFFEE-12", "quantity": quantity},
		},
		"checks": []any{
			map[string]any{
				"sku": "SKU-COFFEE-12", "requested": quantity,
				"onHand": 48, "result": "insufficient_stock",
			},
		},
		"execution": "none",
	}
}

func TestMemoryNightReleaseApprovalReplaysSameSource(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	input := nightReleaseApprovalCreate("SHP-MEM-1", 60)

	first, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-1", input)
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}
	if first.Status != "pending" || len(first.Steps) != 1 {
		t.Fatalf("unexpected first approval: %+v", first)
	}

	decided, err := st.DecideApproval(
		ctx, testOrgID, first.ID, testViewerID, false, "approved", "同意", "trace-night-2",
	)
	if err != nil {
		t.Fatalf("decide approval: %v", err)
	}

	// Another browser re-submits the exact same reviewed payload but picked a
	// different valid approver. The original approval must win unchanged.
	replayInput := input
	replayInput.Approvers = []string{testMemberID}
	replay, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-3", replayInput)
	if err != nil {
		t.Fatalf("replay approval: %v", err)
	}
	if replay.ID != first.ID {
		t.Fatalf("replay id = %s, want %s", replay.ID, first.ID)
	}
	if replay.Status != "approved" {
		t.Fatalf("replay status = %s, want current approved status", replay.Status)
	}
	if len(replay.Steps) != 1 || replay.Steps[0].ApproverID != testViewerID {
		t.Fatalf("replay changed the original approver: %+v", replay.Steps)
	}
	if len(replay.Events) != len(decided.Events) {
		t.Fatalf("replay events = %d, want unchanged %d", len(replay.Events), len(decided.Events))
	}
	audits, err := st.ListAudit(ctx, testOrgID, domain.AuditFilter{Limit: 200})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	creationAudits := 0
	for _, entry := range audits {
		if entry.Action == "approval.submit" && entry.ResourceID == first.ID {
			creationAudits++
		}
	}
	if creationAudits != 1 {
		t.Fatalf("creation audits = %d, want 1", creationAudits)
	}

	list, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Kind: domain.ApprovalKindNightRelease})
	if err != nil {
		t.Fatalf("list approvals: %v", err)
	}
	if list.Total != 1 {
		t.Fatalf("night release approvals = %d, want 1", list.Total)
	}
}

func TestMemoryNightReleaseApprovalDifferentPayloadCreatesNewDecision(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	first, err := st.CreateApproval(
		ctx, testOrgID, testUserID, "trace-night-payload-1",
		nightReleaseApprovalCreate("SHP-MEM-2", 60),
	)
	if err != nil {
		t.Fatalf("create first approval: %v", err)
	}
	second, err := st.CreateApproval(
		ctx, testOrgID, testUserID, "trace-night-payload-2",
		nightReleaseApprovalCreate("SHP-MEM-2", 61),
	)
	if err != nil {
		t.Fatalf("create changed approval: %v", err)
	}
	if second.ID == first.ID {
		t.Fatalf("different reviewed payload must create a new decision, got shared id %s", first.ID)
	}

	list, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Kind: domain.ApprovalKindNightRelease})
	if err != nil {
		t.Fatalf("list approvals: %v", err)
	}
	if list.Total != 2 {
		t.Fatalf("night release approvals = %d, want 2", list.Total)
	}
}

func TestMemoryNightReleaseApprovalDifferentRequesterCreatesNewDecision(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	input := nightReleaseApprovalCreate("SHP-MEM-3", 60)

	first, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-owner-1", input)
	if err != nil {
		t.Fatalf("create first approval: %v", err)
	}
	second, err := st.CreateApproval(ctx, testOrgID, testMemberID, "trace-night-owner-2", input)
	if err != nil {
		t.Fatalf("create second owner approval: %v", err)
	}
	if second.ID == first.ID {
		t.Fatalf("different requester must create a new decision, got shared id %s", first.ID)
	}
}

func TestMemoryNightReleaseApprovalInvalidScopeIsNotIdempotent(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	missingSourceID := nightReleaseApprovalCreate("", 60)
	first, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-scope-1", missingSourceID)
	if err != nil {
		t.Fatalf("create approval without source id: %v", err)
	}
	second, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-scope-2", missingSourceID)
	if err != nil {
		t.Fatalf("create second approval without source id: %v", err)
	}
	if second.ID == first.ID {
		t.Fatalf("unrecognized scope must not be idempotent")
	}

	general := nightReleaseApprovalCreate("SHP-MEM-4", 60)
	general.Kind = "general"
	generalFirst, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-scope-3", general)
	if err != nil {
		t.Fatalf("create general approval: %v", err)
	}
	generalSecond, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-night-scope-4", general)
	if err != nil {
		t.Fatalf("create second general approval: %v", err)
	}
	if generalSecond.ID == generalFirst.ID {
		t.Fatalf("general approval kinds must not be deduplicated by source")
	}
}

func TestMemoryNightReleaseApprovalKeepsDeterministicLegacyOriginal(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()
	payload := nightReleaseApprovalPayload("SHP-MEM-LEGACY", 60)
	createdAt := time.Now().UTC().Add(-2 * time.Hour)

	older := domain.Approval{
		OrgID: testOrgID, ID: "00000000-0000-0000-0000-00000000a001",
		Kind: domain.ApprovalKindNightRelease, Title: "legacy older", Status: "pending",
		Mode: "any", RequesterID: testUserID,
		SourceType: domain.ApprovalSourceTypeNightShipment, SourceID: "SHP-MEM-LEGACY",
		Payload: payload, CreatedAt: createdAt,
	}
	newer := older
	newer.ID = "00000000-0000-0000-0000-00000000a002"
	newer.Title = "legacy newer"
	newer.CreatedAt = createdAt.Add(time.Hour)
	st.approvals[older.ID] = older
	st.approvals[newer.ID] = newer

	replay, err := st.CreateApproval(
		ctx, testOrgID, testUserID, "trace-night-legacy",
		nightReleaseApprovalCreate("SHP-MEM-LEGACY", 60),
	)
	if err != nil {
		t.Fatalf("replay legacy source: %v", err)
	}
	if replay.ID != older.ID {
		t.Fatalf("replay id = %s, want deterministic original %s", replay.ID, older.ID)
	}
	if len(st.approvals) != 2 {
		t.Fatalf("legacy approvals = %d, want both retained", len(st.approvals))
	}
}
