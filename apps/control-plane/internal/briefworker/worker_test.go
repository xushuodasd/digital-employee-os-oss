package briefworker

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestWorkBuildsSourcedDigestFromRSSAndAtom(t *testing.T) {
	var targetRequests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rss":
			fmt.Fprint(w, `<rss version="2.0"><channel>
				<item><title>AI &amp; science [update]</title><link>https://news.example/ai</link><pubDate>Thu, 26 Nov 2026 06:00:00 GMT</pubDate><description>&lt;b&gt;Published&lt;/b&gt; today.</description></item>
				<item><title>Daily transport update</title><link>https://news.example/transport</link></item>
				<item><title>AI bogus link</title><link>javascript:alert(1)</link></item>
			</channel></rss>`)
		case "/atom":
			fmt.Fprint(w, `<feed xmlns="http://www.w3.org/2005/Atom">
				<entry><title>An AI data tool</title><link rel="self" href="https://news.example/data.atom"/><link rel="alternate" href="https://news.example/data"/><updated>2026-11-27T08:00:00Z</updated><summary type="html">&lt;p&gt;A new tool&lt;/p&gt;</summary></entry>
				<entry><title>Duplicated AI science news</title><link href="https://news.example/ai"/></entry>
			</feed>`)
		case "/redirect":
			http.Redirect(w, r, "/target", http.StatusFound)
		case "/target":
			targetRequests.Add(1)
		}
	}))
	defer server.Close()

	sources := []Source{{"RSS wire", server.URL + "/rss"}, {"Atom wire", server.URL + "/atom"}, {"Redirect wire", server.URL + "/redirect"}}
	var events []Event
	err := Work(context.Background(), sources, "AI", func(event Event) error {
		events = append(events, event)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if targetRequests.Load() != 0 {
		t.Fatal("followed feed redirect")
	}
	if len(events) != 3 || events[0].Stage != "fetching" || events[1].Stage != "composing" || events[2].Stage != "done" {
		t.Fatalf("unexpected events: %+v", events)
	}
	markdown := events[2].Markdown
	for _, value := range []string{"An AI data tool", "https://news.example/data", "AI & science", "https://news.example/ai", "RSS wire", "Published today.", "Redirect wire", "2026-11-27"} {
		if !strings.Contains(markdown, value) {
			t.Errorf("markdown missing %q: %s", value, markdown)
		}
	}
	for _, value := range []string{"Daily transport", "javascript:", "data.atom", "Duplicated AI", "<b>"} {
		if strings.Contains(markdown, value) {
			t.Errorf("markdown includes %q: %s", value, markdown)
		}
	}
}

func TestRunnerAuthenticatesBoundsConcurrencyAndStreams(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	defer once.Do(func() { close(release) })
	run := func(ctx context.Context, input Input, emit func(Event) error) error {
		if input.Topic != "AI" {
			t.Errorf("wrong topic %q", input.Topic)
		}
		if err := emit(Event{Stage: "fetching"}); err != nil {
			return err
		}
		close(started)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-release:
			return emit(Event{Stage: "done", Title: "Digest", Markdown: "# Digest"})
		}
	}
	handler, err := newHandler("local-fixture", 1, run)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(handler)
	defer s.Close()
	makeRequest := func(token, body string) *http.Response {
		req, _ := http.NewRequest(http.MethodPost, s.URL+RunPath, strings.NewReader(body))
		req.Header.Set(TokenHeader, token)
		resp, err := s.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	valid := `{"runId":"run-1","topic":"AI"}`
	badToken := makeRequest("different", valid)
	badToken.Body.Close()
	if badToken.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong authentication response: %d", badToken.StatusCode)
	}
	badInput := makeRequest("local-fixture", `{"runId":"run-1","topic":"AI","url":"http://example.org/"}`)
	badInput.Body.Close()
	if badInput.StatusCode != http.StatusBadRequest {
		t.Fatalf("wrong input response: %d", badInput.StatusCode)
	}
	stream := makeRequest("local-fixture", valid)
	defer stream.Body.Close()
	<-started
	if stream.StatusCode != http.StatusOK || !strings.Contains(stream.Header.Get("Content-Type"), "application/x-ndjson") {
		t.Fatalf("unexpected stream response: %d %v", stream.StatusCode, stream.Header)
	}
	busy := makeRequest("local-fixture", valid)
	busy.Body.Close()
	if busy.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("wrong concurrency response: %d", busy.StatusCode)
	}
	once.Do(func() { close(release) })
}

func TestConfiguredSourcesRequireHTTPSUnlessLocalFixtureOptIn(t *testing.T) {
	httpSource := `[{"name":"fixture","url":"http://fixture:8080/feed"}]`
	if _, err := ParseSources(httpSource, false); err == nil {
		t.Fatal("accepted a cleartext source without local opt-in")
	}
	if _, err := ParseSources(httpSource, true); err != nil {
		t.Fatalf("local feed was rejected: %v", err)
	}
	if _, err := ParseSources(`[{"name":"fixture","url":"https://fixture/feed"}]`, false); err != nil {
		t.Fatalf("HTTPS feed was rejected: %v", err)
	}
}

func TestNoMatchDigestRecognizesOnlyTheExactCanonicalReceipt(t *testing.T) {
	const topic = "量子航海观测"
	digest := compose(digestTitle(topic), topic, nil, nil)
	if !NoMatchDigest(digest, topic) {
		t.Fatalf("canonical zero-match digest was not recognized: %q", digest)
	}
	if !NoMatchDigest(digest, "  "+topic+"  ") {
		t.Fatal("scoped topic was not normalized for recognition")
	}
	if NoMatchDigest(digest, "巡星验收通讯") {
		t.Fatal("a digest for another topic was recognized")
	}
	if NoMatchDigest(digest, "") {
		t.Fatal("an empty topic was recognized")
	}

	// Stored checkpoints keep their original date; only a real UTC date is
	// required, never the current day.
	_, dateLine, found := strings.Cut(digest, "生成日期：")
	if !found || len(dateLine) < len(time.DateOnly) {
		t.Fatalf("canonical digest has no generated date: %q", digest)
	}
	today := dateLine[:len(time.DateOnly)]
	old := strings.Replace(digest, today, "2020-02-29", 1)
	if !NoMatchDigest(old, topic) {
		t.Fatal("stored digest with an earlier valid date was not recognized")
	}
	for _, invalid := range []string{"2026-02-30", "not-a-date", "2026-2-9", ""} {
		if NoMatchDigest(strings.Replace(digest, today, invalid, 1), topic) {
			t.Fatalf("invalid generation date %q was recognized", invalid)
		}
	}

	// A matched article may quote the notice verbatim, but it must still reach
	// the provider rather than being mistaken for an empty brief.
	quoted := compose(digestTitle(topic), topic, []article{{
		title:  topic + " " + noMatchNotice,
		link:   "https://news.example/quoted",
		source: "wire",
	}}, nil)
	if NoMatchDigest(quoted, topic) {
		t.Fatalf("article quoting the notice was recognized as empty: %q", quoted)
	}
	if NoMatchDigest(digest+"\n\n附注：额外内容。", topic) {
		t.Fatal("extra paragraph was recognized as the canonical receipt")
	}
	if NoMatchDigest(strings.TrimSuffix(digest, noMatchNotice), topic) {
		t.Fatal("digest without the canonical notice was recognized")
	}
	if NoMatchDigest(strings.Replace(digest, "# 每日简报 · "+topic, "# 每日简报 · 其他", 1), topic) {
		t.Fatal("digest with a different title was recognized")
	}

	// A partially fetched digest carries an unavailable-source section and can
	// never claim that every source was complete with zero matches.
	partial := compose(digestTitle(topic), topic, nil, []string{"wire"})
	if NoMatchDigest(partial, topic) {
		t.Fatalf("partial digest was recognized as a complete no-news receipt: %q", partial)
	}

	escaped := "AI [监管] *观测*"
	escapedDigest := compose(digestTitle(escaped), escaped, nil, nil)
	if !NoMatchDigest(escapedDigest, escaped) {
		t.Fatalf("escaped canonical heading was not recognized: %q", escapedDigest)
	}
}

func TestFetchedDigestAlignsWithNoMatchRecognition(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/unrelated":
			fmt.Fprint(w, `<rss version="2.0"><channel>
				<item><title>巡星验收通讯</title><link>https://news.example/formal</link><description>当前检出的固定测试内容。</description></item>
			</channel></rss>`)
		case "/matching":
			fmt.Fprint(w, `<rss version="2.0"><channel>
				<item><title>量子航海观测日志</title><link>https://news.example/matching</link></item>
			</channel></rss>`)
		default:
			http.Error(w, "unavailable", http.StatusBadGateway)
		}
	}))
	defer server.Close()

	const unrelatedTopic = "量子航海观测"
	digest, err := FetchDigest(context.Background(), []Source{{"wire", server.URL + "/unrelated"}}, unrelatedTopic)
	if err != nil {
		t.Fatal(err)
	}
	if !NoMatchDigest(digest, unrelatedTopic) {
		t.Fatalf("genuine zero-match fetch was not recognized: %q", digest)
	}

	matched, err := FetchDigest(context.Background(), []Source{{"wire", server.URL + "/matching"}}, unrelatedTopic)
	if err != nil {
		t.Fatal(err)
	}
	if NoMatchDigest(matched, unrelatedTopic) {
		t.Fatalf("matching article was recognized as no-news: %q", matched)
	}

	partial, err := FetchDigest(context.Background(), []Source{
		{"wire", server.URL + "/unrelated"},
		{"offline", server.URL + "/outage"},
	}, unrelatedTopic)
	if err != nil {
		t.Fatal(err)
	}
	if NoMatchDigest(partial, unrelatedTopic) {
		t.Fatalf("partially fetched digest was recognized as complete: %q", partial)
	}

	if _, err := FetchDigest(context.Background(), []Source{{"offline", server.URL + "/outage"}}, unrelatedTopic); err == nil {
		t.Fatal("all-source outage produced a digest")
	}
}

func TestRunnerRejectsMissingOrMalformedTerminalEvents(t *testing.T) {
	emit := func(_ Event) error { return nil }
	for _, input := range []string{
		"",
		"{\"stage\":\"fetching\"}\n",
		"{\"stage\":\"done\",\"title\":\"untrusted\",\"markdown\":\"untrusted\"}\n",
		"{\"stage\":\"fetching\"}\n{\"stage\":\"composing\"}\n{\"stage\":\"done\",\"title\":\"result\",\"markdown\":\"brief\"}\n{\"stage\":\"failed\",\"error\":\"contradiction\"}\n",
	} {
		if _, err := relayEvents(strings.NewReader(input), emit); err == nil {
			t.Errorf("accepted malformed worker output %q", input)
		}
	}
}
