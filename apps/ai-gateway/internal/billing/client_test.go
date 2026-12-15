package billing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func testClient(serverURL string) *Client {
	return NewClient(config.Billing{
		Mode:            config.BillingEnforce,
		ControlPlaneURL: serverURL,
		InternalToken:   "internal-secret",
		TimeoutMS:       500,
	})
}

func TestReserve(t *testing.T) {
	var gotPath, gotToken string
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotToken = r.Header.Get("X-Internal-Token")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"res-1","orgId":"org-1","requestId":"trace-1","model":"deos-fast","currency":"CNY","reservedMicros":900,"settledMicros":0,"status":"held"}`)
	}))
	defer server.Close()

	client := testClient(server.URL)
	reservation, err := client.Reserve(context.Background(), ReserveRequest{
		OrgID: "org-1", RequestID: "trace-1", Model: "deos-fast", AmountMicros: 900,
	})
	if err != nil {
		t.Fatalf("Reserve: %v", err)
	}
	if gotPath != "/internal/v1/billing/reserve" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotToken != "internal-secret" {
		t.Fatalf("token = %q", gotToken)
	}
	if gotBody["requestId"] != "trace-1" || gotBody["amountMicros"] != float64(900) {
		t.Fatalf("body = %#v", gotBody)
	}
	if reservation.ID != "res-1" || reservation.ReservedMicros != 900 || reservation.Status != "held" {
		t.Fatalf("reservation = %+v", reservation)
	}
}

func TestReserveInsufficientBalance(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusPaymentRequired)
		fmt.Fprint(w, `{"code":"INSUFFICIENT_BALANCE","message":"insufficient balance"}`)
	}))
	defer server.Close()

	client := testClient(server.URL)
	_, err := client.Reserve(context.Background(), ReserveRequest{
		OrgID: "org-1", RequestID: "trace-1", Model: "deos-fast", AmountMicros: 900,
	})
	if !errors.Is(err, ErrInsufficientBalance) {
		t.Fatalf("err = %v, want ErrInsufficientBalance", err)
	}
}

func TestReserveBudgetExceeded(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusPaymentRequired)
		fmt.Fprint(w, `{"code":"BUDGET_EXCEEDED","message":"budget exceeded"}`)
	}))
	defer server.Close()

	client := testClient(server.URL)
	_, err := client.Reserve(context.Background(), ReserveRequest{
		OrgID: "org-1", RequestID: "trace-1", Model: "deos-fast", AmountMicros: 900,
	})
	if !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("err = %v, want ErrBudgetExceeded", err)
	}
	if errors.Is(err, ErrInsufficientBalance) {
		t.Fatalf("budget error must not be classified as balance error")
	}
}

func TestSettleAndRelease(t *testing.T) {
	paths := make([]string, 0, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"res-1","status":"ok"}`)
	}))
	defer server.Close()

	client := testClient(server.URL)
	if err := client.Settle(context.Background(), SettleRequest{
		OrgID: "org-1", RequestID: "trace-1", ActualMicros: 600, PromptTokens: 10, CompletionTokens: 5,
	}); err != nil {
		t.Fatalf("Settle: %v", err)
	}
	if err := client.Release(context.Background(), ReleaseRequest{OrgID: "org-1", RequestID: "trace-1"}); err != nil {
		t.Fatalf("Release: %v", err)
	}
	if len(paths) != 2 || paths[0] != "/internal/v1/billing/settle" || paths[1] != "/internal/v1/billing/release" {
		t.Fatalf("paths = %v", paths)
	}
}

func TestAPIError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		fmt.Fprint(w, `{"code":"BILLING_DISABLED","message":"not configured"}`)
	}))
	defer server.Close()

	client := testClient(server.URL)
	err := client.Settle(context.Background(), SettleRequest{OrgID: "org-1", RequestID: "trace-1"})
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusServiceUnavailable || apiErr.Code != "BILLING_DISABLED" {
		t.Fatalf("err = %#v", err)
	}
}
