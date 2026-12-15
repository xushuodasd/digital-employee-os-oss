package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/engine"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/cloudagent/tools"
	"github.com/deos/control-plane/internal/nodeagent"
)

func TestOfficialModelForJobUsesRetryOnlyForTheDailyBrief(t *testing.T) {
	plain, err := dialogofficial.New("http://127.0.0.1:8082", "local-internal-token", "formal-brief")
	if err != nil {
		t.Fatalf("plain scheduled client: %v", err)
	}
	retry, err := dialogofficial.New("http://127.0.0.1:8082", "local-internal-token", "formal-brief",
		dialogofficial.WithUpstreamUnavailableRetry())
	if err != nil {
		t.Fatalf("retry scheduled client: %v", err)
	}
	adapter := &executionAdapter{officialModel: plain, retryOfficialModel: retry}

	// Both scheduled and manual runs of the saved daily brief use the same
	// daily-brief skill; the job has no trigger field that could widen it.
	if got := adapter.officialModelFor(queue.Job{Skill: queue.SkillDailyBrief}); got != retry {
		t.Fatal("daily-brief job did not use the opted-in client")
	}
	if got := adapter.officialModelFor(queue.Job{Skill: queue.SkillCSVSummary}); got != plain {
		t.Fatal("csv-summary job used the opted-in client")
	}
	if got := adapter.officialModelFor(queue.Job{Skill: "unknown"}); got != plain {
		t.Fatal("unknown job used the opted-in client")
	}

	// Without an explicit operator opt-in there is no retry client at all.
	defaults := &executionAdapter{officialModel: plain}
	if got := defaults.officialModelFor(queue.Job{Skill: queue.SkillDailyBrief}); got != plain {
		t.Fatal("daily-brief job used a retry client without the explicit opt-in")
	}
}

func TestAuthorizeRecipient(t *testing.T) {
	const owner = "owner@example.test"

	tests := []struct {
		name    string
		raw     string
		want    string
		wantErr bool
	}{
		{name: "unset", raw: "", want: ""},
		{name: "owner", raw: owner, want: owner},
		{name: "other mailbox", raw: "other@example.test", wantErr: true},
		{name: "case differs", raw: "Owner@example.test", wantErr: true},
		{name: "display name", raw: "Owner <owner@example.test>", wantErr: true},
		{name: "address list", raw: "owner@example.test, other@example.test", wantErr: true},
		{name: "missing domain", raw: "owner", wantErr: true},
		{name: "control character", raw: "owner@example.test\nbcc", wantErr: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := authorizeRecipient(test.raw, owner)
			if test.wantErr {
				if err == nil {
					t.Fatalf("authorizeRecipient(%q) = %q, want error", test.raw, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("authorizeRecipient(%q): %v", test.raw, err)
			}
			if got != test.want {
				t.Fatalf("authorizeRecipient(%q) = %q, want %q", test.raw, got, test.want)
			}
		})
	}
}

func TestDecodeSpec(t *testing.T) {
	spec, err := decodeSpec(json.RawMessage(`{"topic":"Weekly","sourcePath":"data/in.csv","recipient":"owner@example.test"}`))
	if err != nil {
		t.Fatalf("decodeSpec: %v", err)
	}
	if spec.Topic != "Weekly" || spec.SourcePath != "data/in.csv" || spec.Recipient != "owner@example.test" {
		t.Fatalf("spec = %#v", spec)
	}

	if _, err := decodeSpec(nil); err != nil {
		t.Fatalf("empty spec: %v", err)
	}
	if _, err := decodeSpec(json.RawMessage(`{"topic":"Weekly","unknown":true}`)); err == nil {
		t.Fatal("unknown field accepted")
	}
	if _, err := decodeSpec(json.RawMessage(`{"topic":"Weekly"}{"topic":"Twice"}`)); err == nil {
		t.Fatal("trailing value accepted")
	}
}

func TestToolErrorClassifiesTrustedToolFailures(t *testing.T) {
	insufficient := &dialogofficial.Error{
		Code:    dialogofficial.CodeInsufficientBalance,
		Message: "wallet org-1 secret-token",
	}
	budget := &dialogofficial.Error{
		Code:    dialogofficial.CodeBudgetExceeded,
		Message: "private budget detail",
	}
	tests := []struct {
		name string
		tool string
		err  error
		code string
	}{
		{
			name: "authorized sources are not configured",
			tool: engine.ToolSourcesRead,
			err:  fmt.Errorf("%w: news sources", tools.ErrToolUnavailable),
			code: engine.CodeSourceUnavailable,
		},
		{
			name: "source fetch failed",
			tool: engine.ToolSourcesRead,
			err:  errors.New("read configured sources: dial https://feeds.example/private: timeout"),
			code: engine.CodeSourceUnavailable,
		},
		{
			name: "workspace network policy blocks sources",
			tool: engine.ToolSourcesRead,
			err:  tools.ErrNetworkDenied,
			code: engine.CodeNetworkBlocked,
		},
		{
			name: "model gateway failed",
			tool: engine.ToolModelSummarize,
			err:  errors.New("AI gateway request failed (HTTP 503)"),
			code: engine.CodeModelUnavailable,
		},
		{
			name: "model gateway not configured",
			tool: engine.ToolModelSummarize,
			err:  fmt.Errorf("%w: AI gateway", tools.ErrToolUnavailable),
			code: engine.CodeModelUnavailable,
		},
		{
			name: "untyped insufficient balance text is not billing",
			tool: engine.ToolModelSummarize,
			err:  errors.New("AI gateway request failed (HTTP 402, insufficient_balance)"),
			code: engine.CodeModelUnavailable,
		},
		{
			name: "typed insufficient balance",
			tool: engine.ToolModelSummarize,
			err:  insufficient,
			code: engine.CodeBillingUnavailable,
		},
		{
			name: "typed budget exhausted",
			tool: engine.ToolModelSummarize,
			err:  budget,
			code: engine.CodeBillingUnavailable,
		},
		{
			name: "workspace volume is not configured",
			tool: engine.ToolFilesRead,
			err:  fmt.Errorf("%w: workspace volumes", tools.ErrToolUnavailable),
			code: engine.CodeVolumeUnavailable,
		},
		{
			name: "workspace file write failed",
			tool: engine.ToolFilesWrite,
			err:  errors.New("write workspace artifact: /data/private.csv: disk full"),
			code: engine.CodeVolumeUnavailable,
		},
		{
			name: "other trusted tool falls back",
			tool: engine.ToolMailSend,
			err:  errors.New("dial smtp.internal:25: connection refused"),
			code: engine.CodeToolFailed,
		},
		{
			name: "unknown runner tool falls back",
			tool: "shell.exec",
			err:  errors.New("runner supplied command"),
			code: engine.CodeToolFailed,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := toolError(context.Background(), test.tool, test.err)
			if code := engine.ErrorCode(got); code != test.code {
				t.Fatalf("code = %q, want %q (%v)", code, test.code, got)
			}
			for _, raw := range []string{"feeds.example", "secret-token", "private budget", "smtp.internal", "/data/private.csv", "shell.exec"} {
				if strings.Contains(got.Error(), raw) {
					t.Fatalf("raw tool text %q leaked into %q", raw, got.Error())
				}
			}
		})
	}
}

func TestToolErrorPreservesSpecialFailures(t *testing.T) {
	t.Run("delivery unknown", func(t *testing.T) {
		got := toolError(context.Background(), engine.ToolMailSend, fmt.Errorf("send: %w", tools.ErrDeliveryUnknown))
		if code := engine.ErrorCode(got); code != engine.CodeDeliveryUnknown {
			t.Fatalf("code = %q, want %q", code, engine.CodeDeliveryUnknown)
		}
		if strings.Contains(got.Error(), "send:") {
			t.Fatalf("raw delivery detail leaked into %q", got.Error())
		}
	})
	t.Run("queue delivery unknown", func(t *testing.T) {
		got := toolError(context.Background(), engine.ToolMailSend, queue.ErrDeliveryUnknown)
		if code := engine.ErrorCode(got); code != engine.CodeDeliveryUnknown {
			t.Fatalf("code = %q, want %q", code, engine.CodeDeliveryUnknown)
		}
	})
	t.Run("lease lost", func(t *testing.T) {
		got := toolError(context.Background(), engine.ToolSourcesRead, fmt.Errorf("check: %w", queue.ErrLeaseLost))
		if code := engine.ErrorCode(got); code != engine.CodeLeaseLost {
			t.Fatalf("code = %q, want %q", code, engine.CodeLeaseLost)
		}
	})
	t.Run("canceled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if got := toolError(ctx, engine.ToolSourcesRead, errors.New("canceled dependency")); !errors.Is(got, context.Canceled) {
			t.Fatalf("error = %v, want context.Canceled", got)
		}
	})
	t.Run("deadline", func(t *testing.T) {
		ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		defer cancel()
		if got := toolError(ctx, engine.ToolModelSummarize, errors.New("timed out dependency")); !errors.Is(got, context.DeadlineExceeded) {
			t.Fatalf("error = %v, want context.DeadlineExceeded", got)
		}
	})
}

func TestRunErrorReturnsFixedReasonsAndRedactsRunnerText(t *testing.T) {
	adapter := &executionAdapter{}
	tests := []struct {
		code   string
		reason string
	}{
		{engine.CodeSourceUnavailable, reasonSourceUnavailable},
		{engine.CodeNetworkBlocked, reasonNetworkBlocked},
		{engine.CodeModelUnavailable, reasonModelUnavailable},
		{engine.CodeVolumeUnavailable, reasonVolumeUnavailable},
		{engine.CodeBillingUnavailable, reasonBillingUnavailable},
		{engine.CodeToolFailed, reasonToolFailed},
	}
	const runnerText = "https://provider.example/v1 /etc/passwd api-key-secret"
	for _, test := range tests {
		t.Run(test.code, func(t *testing.T) {
			_, err := adapter.runError(
				context.Background(),
				queue.Job{ID: "run-fixed-reason"},
				nodeagent.VolumeView{},
				engine.NewError(test.code, runnerText),
			)
			if err == nil {
				t.Fatal("expected a run failure")
			}
			if err.Error() != test.reason {
				t.Fatalf("reason = %q, want %q", err.Error(), test.reason)
			}
			if strings.Contains(err.Error(), "provider.example") ||
				strings.Contains(err.Error(), "passwd") ||
				strings.Contains(err.Error(), "api-key-secret") {
				t.Fatalf("runner text leaked into %q", err.Error())
			}
		})
	}
	t.Run("unknown code keeps the generic failure", func(t *testing.T) {
		_, err := adapter.runError(
			context.Background(),
			queue.Job{ID: "run-unknown-code"},
			nodeagent.VolumeView{},
			engine.NewError("runner_supplied_code", runnerText),
		)
		if err == nil || err.Error() != "run execution failed" {
			t.Fatalf("error = %v, want the existing generic failure", err)
		}
		if strings.Contains(err.Error(), "provider.example") || strings.Contains(err.Error(), "api-key-secret") {
			t.Fatalf("runner text leaked into %q", err.Error())
		}
	})
}

func TestRunErrorPreservesSpecialFailures(t *testing.T) {
	adapter := &executionAdapter{}
	job := queue.Job{ID: "run-special"}
	volume := nodeagent.VolumeView{}

	t.Run("delivery unknown", func(t *testing.T) {
		_, err := adapter.runError(context.Background(), job, volume,
			engine.NewError(engine.CodeDeliveryUnknown, "raw smtp detail"))
		if !errors.Is(err, queue.ErrDeliveryUnknown) {
			t.Fatalf("error = %v, want queue.ErrDeliveryUnknown", err)
		}
	})
	t.Run("lease lost", func(t *testing.T) {
		_, err := adapter.runError(context.Background(), job, volume,
			engine.NewError(engine.CodeLeaseLost, "raw lease detail"))
		if !errors.Is(err, queue.ErrLeaseLost) {
			t.Fatalf("error = %v, want queue.ErrLeaseLost", err)
		}
	})
	t.Run("canceled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		_, err := adapter.runError(ctx, job, volume, engine.NewError(engine.CodeToolFailed, "raw detail"))
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("error = %v, want context.Canceled", err)
		}
	})
	t.Run("deadline", func(t *testing.T) {
		ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		defer cancel()
		_, err := adapter.runError(ctx, job, volume, engine.NewError(engine.CodeToolFailed, "raw detail"))
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("error = %v, want context.DeadlineExceeded", err)
		}
	})
}
