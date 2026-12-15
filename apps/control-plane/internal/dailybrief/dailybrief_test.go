package dailybrief

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestNormalizePlanScheduleAndMailbox(t *testing.T) {
	now := time.Date(2026, time.November, 29, 0, 30, 0, 0, time.UTC)
	input := PlanInput{Topic: "  太空  ", Time: "08:30", Timezone: "Asia/Shanghai", Enabled: true, Recipient: "news@example.test"}
	plan, err := NormalizePlan(input, now)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Topic != "太空" || plan.NextRunAt == nil || !plan.NextRunAt.Equal(now.AddDate(0, 0, 1)) {
		t.Fatalf("plan = %+v", plan)
	}
	input.Enabled = false
	if disabled, err := NormalizePlan(input, now); err != nil || disabled.NextRunAt != nil {
		t.Fatalf("disabled = %+v, %v", disabled, err)
	}
	input.Recipient = "News <news@example.test>"
	if _, err := NormalizePlan(input, now); err == nil {
		t.Fatal("display name in recipient accepted")
	}
	input.Recipient = ""
	for _, invalid := range []string{"太\t空", "太\u007f空", strings.Repeat("太", 121)} {
		input.Topic = invalid
		if _, err := NormalizePlan(input, now); err == nil {
			t.Fatalf("unsupported topic %q accepted", invalid)
		}
	}
}

func TestRunnerReadsProgressAndResult(t *testing.T) {
	const token = "brief-test-runner-token-only-for-local-testing"
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input map[string]string
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
		}
		if r.Method != http.MethodPost || r.URL.Path != runnerPath || r.Header.Get(runnerHeader) != token ||
			input["runId"] != "run-1" || input["topic"] != "太空" {
			t.Errorf("unexpected runner request: %s %s %#v", r.Method, r.URL.Path, input)
		}
		fmt.Fprintln(w, `{"stage":"fetching"}`)
		fmt.Fprintln(w, `{"stage":"composing"}`)
		fmt.Fprintln(w, `{"stage":"done","title":"太空简报","markdown":"## 今日动态"}`)
	}))
	defer node.Close()
	runner, err := NewRunner(node.URL, token)
	if err != nil {
		t.Fatal(err)
	}
	var stages []string
	result, err := runner.Run(t.Context(), "run-1", "太空", func(stage string) error {
		stages = append(stages, stage)
		return nil
	})
	if err != nil || result.Title != "太空简报" || result.Markdown != "## 今日动态" ||
		!slices.Equal(stages, []string{"fetching", "composing"}) {
		t.Fatalf("runner = %+v, %v, %v", result, stages, err)
	}
}

func TestRunnerSeparatesBusyRejectionFromUnavailable(t *testing.T) {
	const token = "brief-test-runner-token-only-for-local-testing"
	for _, test := range []struct {
		retryAfter string
		wantDelay  time.Duration
	}{
		{retryAfter: "2", wantDelay: 2 * time.Second},
		{retryAfter: "0", wantDelay: time.Second},
		{retryAfter: "3600", wantDelay: 30 * time.Second},
		{retryAfter: "", wantDelay: 0},
	} {
		t.Run(test.retryAfter, func(t *testing.T) {
			node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if test.retryAfter != "" {
					w.Header().Set("Retry-After", test.retryAfter)
				}
				w.WriteHeader(http.StatusServiceUnavailable)
			}))
			defer node.Close()
			runner, err := NewRunner(node.URL, token)
			if err != nil {
				t.Fatal(err)
			}
			_, err = runner.Run(t.Context(), "run-1", "太空", func(string) error { return nil })
			var busy *runnerBusyError
			if test.wantDelay != 0 {
				if !errors.As(err, &busy) || busy.delay != test.wantDelay {
					t.Fatalf("expected busy retry after %v, got %v", test.wantDelay, err)
				}
			} else {
				var unavailable *runnerError
				if !errors.As(err, &unavailable) || !unavailable.retryable {
					t.Fatalf("expected generic unavailable error, got %v", err)
				}
			}
		})
	}
}

func TestRunnerDoesNotForwardCredentialsOnRedirect(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("redirect was followed")
	}))
	defer other.Close()
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer node.Close()
	runner, err := NewRunner(node.URL, strings.Repeat("r", 32))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := runner.Run(context.Background(), "run-1", "太空", func(string) error { return nil }); err == nil {
		t.Fatal("expected redirect error")
	}
}
