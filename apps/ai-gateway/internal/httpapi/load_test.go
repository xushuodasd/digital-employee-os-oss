package httpapi

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

type ledgerStub struct {
	mu           sync.Mutex
	balance      int64
	reserved     int64
	holds        map[string]int64
	reserveCalls int
	settleCalls  int
	releaseCalls int
}

func newLedgerStub(balance int64) *ledgerStub {
	return &ledgerStub{balance: balance, holds: make(map[string]int64)}
}

func (s *ledgerStub) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/internal/v1/billing/reserve":
		var req struct {
			OrgID        string `json:"orgId"`
			RequestID    string `json:"requestId"`
			Model        string `json:"model"`
			Currency     string `json:"currency"`
			AmountMicros int64  `json:"amountMicros"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.reserveCalls++
		if s.balance-s.reserved < req.AmountMicros {
			w.WriteHeader(http.StatusPaymentRequired)
			fmt.Fprint(w, `{"code":"INSUFFICIENT_BALANCE","message":"insufficient balance"}`)
			return
		}
		s.reserved += req.AmountMicros
		s.holds[req.RequestID] = req.AmountMicros
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":             "res-" + req.RequestID,
			"orgId":          req.OrgID,
			"requestId":      req.RequestID,
			"model":          req.Model,
			"currency":       req.Currency,
			"reservedMicros": req.AmountMicros,
			"settledMicros":  0,
			"status":         "held",
		})
	case "/internal/v1/billing/settle":
		var req struct {
			RequestID    string `json:"requestId"`
			ActualMicros int64  `json:"actualMicros"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.settleCalls++
		held := s.holds[req.RequestID]
		delete(s.holds, req.RequestID)
		if held > s.reserved {
			held = s.reserved
		}
		s.reserved -= held
		s.balance -= req.ActualMicros
		fmt.Fprint(w, `{"status":"settled"}`)
	case "/internal/v1/billing/release":
		var req struct {
			RequestID string `json:"requestId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.releaseCalls++
		held := s.holds[req.RequestID]
		delete(s.holds, req.RequestID)
		if held > s.reserved {
			held = s.reserved
		}
		s.reserved -= held
		fmt.Fprint(w, `{"status":"released"}`)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func loadTestRouter(t *testing.T, controlPlaneURL string) http.Handler {
	t.Helper()
	raw := fmt.Sprintf(`{
	  "currency": "CNY",
	  "request_timeout_ms": 30000,
	  "retry": {"max_attempts_per_upstream": 1},
	  "billing": {
	    "mode": "enforce",
	    "control_plane_url": %q,
	    "internal_token_env": "INTERNAL_API_TOKEN",
	    "timeout_ms": 2000
	  },
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{
	    "id": "deos-fast",
	    "max_output_tokens": 64,
	    "candidates": [{
	      "upstream": "mock", "model": "mock-fast",
	      "input_micros_per_1k": 2000, "output_micros_per_1k": 8000,
	      "upstream_input_micros_per_1k": 1000, "upstream_output_micros_per_1k": 4000
	    }]
	  }]
	}`, controlPlaneURL)
	cfg, err := config.Parse([]byte(raw), func(key string) string {
		if key == "INTERNAL_API_TOKEN" {
			return "load-token"
		}
		return ""
	})
	if err != nil {
		t.Fatalf("config.Parse: %v", err)
	}
	cfg.JWTSecret = testSecret
	return NewRouter(slog.New(slog.NewTextHandler(nopWriter{}, nil)), cfg)
}

func TestGatewayHandles1000ConcurrentChats(t *testing.T) {
	stub := newLedgerStub(10_000_000)
	controlPlane := httptest.NewServer(http.HandlerFunc(stub.handle))
	defer controlPlane.Close()

	gateway := httptest.NewServer(loadTestRouter(t, controlPlane.URL))
	defer gateway.Close()

	token := signToken(t)
	client := &http.Client{Timeout: 20 * time.Second}

	const workers = 1000
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	costs := make([]int64, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			body := fmt.Sprintf(
				`{"model":"deos-fast","messages":[{"role":"user","content":"load %d"}]}`, i,
			)
			req, err := http.NewRequest(http.MethodPost, gateway.URL+"/v1/chat/completions", strings.NewReader(body))
			if err != nil {
				errs <- err
				return
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("X-Request-Id", fmt.Sprintf("load-%04d", i))
			resp, err := client.Do(req)
			if err != nil {
				errs <- err
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				errs <- fmt.Errorf("request %d status %d", i, resp.StatusCode)
				return
			}
			var payload struct {
				Deos struct {
					CostMicros int64 `json:"cost_micros"`
				} `json:"deos"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
				errs <- err
				return
			}
			costs[i] = payload.Deos.CostMicros
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("load request: %v", err)
	}

	var total int64
	for _, cost := range costs {
		total += cost
	}
	if total <= 0 {
		t.Fatalf("total cost = %d", total)
	}

	stub.mu.Lock()
	defer stub.mu.Unlock()
	if stub.reserveCalls != workers || stub.settleCalls != workers || stub.releaseCalls != 0 {
		t.Fatalf("calls reserve=%d settle=%d release=%d",
			stub.reserveCalls, stub.settleCalls, stub.releaseCalls)
	}
	if stub.balance != 10_000_000-total {
		t.Fatalf("balance = %d, want %d", stub.balance, 10_000_000-total)
	}
	if stub.reserved != 0 || len(stub.holds) != 0 {
		t.Fatalf("reserved = %d holds = %d", stub.reserved, len(stub.holds))
	}
}
