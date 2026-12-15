package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
)

const testNoNewsNotice = "已检查新闻源，未发现与当前主题匹配的新闻。"

func testNoNewsContent(topic, date string) string {
	return fmt.Sprintf("# 每日简报 · %s\n\n生成日期：%s（UTC）\n\n%s", topic, date, testNoNewsNotice)
}

func testSummarizeArgsJSON(t *testing.T, content, topic string) string {
	t.Helper()
	raw, err := json.Marshal(summarizeArgs{Content: content, Topic: topic})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestSourcesReadNoMatchDigestSkipsGatewayEndToEnd(t *testing.T) {
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `<rss version="2.0"><channel>
			<item><title>巡星验收通讯</title><link>https://news.example/formal</link><description>当前检出的固定测试内容。</description></item>
		</channel></rss>`)
	}))
	defer feed.Close()
	var gatewayCalls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		gatewayCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"model summary"}}]}`)
	}))
	defer gateway.Close()
	broker := newBroker(t, Config{
		SourcesJSON:  fmt.Sprintf(`[{"name":"wire","url":"%s/feed"}]`, feed.URL),
		AllowHTTP:    true,
		GatewayURL:   gateway.URL,
		GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
	})
	scope := testScope(SkillDailyBrief)
	scope.Topic = "量子航海观测"

	source, err := call(t, broker, scope, ToolSourcesRead, ToolSourcesRead, `{}`)
	if err != nil {
		t.Fatal(err)
	}
	digest, _ := source["content"].(string)
	if !strings.Contains(digest, "已检查新闻源，未发现与当前主题匹配的新闻。") {
		t.Fatalf("sources.read did not produce a zero-match digest: %q", digest)
	}
	payload, err := call(t, broker, scope, ToolModelSummarize, ToolModelSummarize, testSummarizeArgsJSON(t, digest, scope.Topic))
	if err != nil {
		t.Fatal(err)
	}
	if payload["content"] != digest {
		t.Fatalf("digest changed: %v", payload["content"])
	}
	if gatewayCalls.Load() != 0 {
		t.Fatalf("gateway called %d times", gatewayCalls.Load())
	}
}

func TestDailyBriefNoMatchDigestSkipsLegacyGateway(t *testing.T) {
	var gatewayCalls, tokenCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		gatewayCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"model summary"}}]}`)
	}))
	defer server.Close()

	leaseChecks := 0
	broker := newBroker(t, Config{
		GatewayURL:   server.URL,
		GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) {
			tokenCalls.Add(1)
			return "run-token", nil
		},
		CheckLease: func(context.Context, Scope) error {
			leaseChecks++
			return nil
		},
	})

	scope := testScope(SkillDailyBrief)
	for _, date := range []string{time.Now().UTC().Format(time.DateOnly), "2020-02-29"} {
		content := testNoNewsContent("AI", date)
		payload, err := call(t, broker, scope, ToolModelSummarize, ToolModelSummarize, testSummarizeArgsJSON(t, content, "AI"))
		if err != nil {
			t.Fatalf("date %s: %v", date, err)
		}
		if payload["content"] != content {
			t.Fatalf("date %s: digest changed: %v", date, payload["content"])
		}
	}
	if gatewayCalls.Load() != 0 {
		t.Fatalf("gateway called %d times", gatewayCalls.Load())
	}
	if tokenCalls.Load() != 0 {
		t.Fatalf("gateway capability requested %d times", tokenCalls.Load())
	}
	if leaseChecks < 2 {
		t.Fatalf("lease checks = %d", leaseChecks)
	}
}

func TestDailyBriefNoMatchDigestSkipsOfficialProvider(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		http.Error(w, "provider must not be called", http.StatusInternalServerError)
	}))
	defer server.Close()
	client, err := dialogofficial.New(server.URL, "fixture-token", "fixture-summary")
	if err != nil {
		t.Fatal(err)
	}
	broker := newBroker(t, Config{OfficialModel: client})

	content := testNoNewsContent("AI", "2020-02-29")
	payload, err := call(t, broker, testScope(SkillDailyBrief), ToolModelSummarize, ToolModelSummarize, testSummarizeArgsJSON(t, content, "AI"))
	if err != nil {
		t.Fatal(err)
	}
	if payload["content"] != content {
		t.Fatalf("digest changed: %v", payload["content"])
	}
	if requests.Load() != 0 {
		t.Fatalf("official gateway called %d times", requests.Load())
	}
}

func TestDailyBriefNonCanonicalDigestsStillUseProvider(t *testing.T) {
	var gatewayCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		gatewayCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"model summary"}}]}`)
	}))
	defer server.Close()
	broker := newBroker(t, Config{
		GatewayURL:   server.URL,
		GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
	})

	const date = "2020-02-29"
	canonical := testNoNewsContent("AI", date)
	quoted := fmt.Sprintf("# 每日简报 · AI\n\n生成日期：%s（UTC）\n\n## [%s](https://news.example/quoted)\n\n来源：wire",
		date, testNoNewsNotice)
	partial := canonical + "\n\n## 暂未读取的来源\n\n- wire"
	cases := []struct {
		name    string
		skill   string
		key     string
		topic   string
		content string
	}{
		{name: "matched article quotes the notice", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: quoted},
		{name: "wrong scoped topic", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: testNoNewsContent("机器人", date)},
		{name: "wrong argument topic", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "机器人", content: canonical},
		{name: "wrong step", skill: SkillDailyBrief, key: "csv.summarize", topic: "AI", content: canonical},
		{name: "wrong skill", skill: SkillCSVSummary, key: ToolModelSummarize, topic: "AI", content: canonical},
		{name: "invalid date", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: testNoNewsContent("AI", "2026-02-30")},
		{name: "extra paragraph", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: canonical + "\n\n附注：额外内容。"},
		{name: "missing notice", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: strings.TrimSuffix(canonical, testNoNewsNotice)},
		{name: "partial fetch", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: partial},
		{name: "source outage", skill: SkillDailyBrief, key: ToolModelSummarize, topic: "AI", content: "configured news sources are unavailable"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gatewayCalls.Store(0)
			scope := testScope(tc.skill)
			scope.Topic = "AI"
			payload, err := call(t, broker, scope, ToolModelSummarize, tc.key, testSummarizeArgsJSON(t, tc.content, tc.topic))
			if err != nil {
				t.Fatal(err)
			}
			if payload["content"] != "model summary" {
				t.Fatalf("provider result = %v", payload["content"])
			}
			if gatewayCalls.Load() != 1 {
				t.Fatalf("gateway calls = %d, want 1", gatewayCalls.Load())
			}
		})
	}
}

func TestNoMatchDigestStillRequiresLiveLeaseAndValidInput(t *testing.T) {
	var gatewayCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		gatewayCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"model summary"}}]}`)
	}))
	defer server.Close()

	leaseErr := errors.New("lease expired")
	checks := 0
	broker := newBroker(t, Config{
		GatewayURL:   server.URL,
		GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
		CheckLease: func(context.Context, Scope) error {
			checks++
			if checks >= 2 {
				return leaseErr
			}
			return nil
		},
	})
	content := testNoNewsContent("AI", "2020-02-29")
	if _, err := call(t, broker, testScope(SkillDailyBrief), ToolModelSummarize, ToolModelSummarize, testSummarizeArgsJSON(t, content, "AI")); !errors.Is(err, leaseErr) {
		t.Fatalf("lease error = %v", err)
	}
	if gatewayCalls.Load() != 0 {
		t.Fatalf("gateway called after lease loss %d times", gatewayCalls.Load())
	}

	bounded := newBroker(t, Config{
		GatewayURL:   server.URL,
		GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
	})
	for _, args := range []string{
		testSummarizeArgsJSON(t, "", "AI"),
		testSummarizeArgsJSON(t, strings.Repeat("x", maxContentBytes+1), "AI"),
		testSummarizeArgsJSON(t, content, ""),
	} {
		if _, err := call(t, bounded, testScope(SkillDailyBrief), ToolModelSummarize, ToolModelSummarize, args); !errors.Is(err, ErrInvalidArgs) {
			t.Errorf("invalid args passed the no-match checks: %v", err)
		}
	}
	if gatewayCalls.Load() != 0 {
		t.Fatalf("gateway called for invalid input %d times", gatewayCalls.Load())
	}
}
