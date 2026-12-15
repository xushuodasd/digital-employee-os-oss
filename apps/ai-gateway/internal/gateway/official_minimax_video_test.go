package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

const (
	h3Model   = "MiniMax-H3"
	h3JobID   = "987654321012345"
	h3TestURL = "https://cdn.hailuoai.com/mock/output.mp4?signature=test"
)

var h3TestMP4 = "\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"

func TestOfficialMiniMaxVideoReleasesHoldWhenResultExceedsProxyBudget(t *testing.T) {
	target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{
		ID: "provider-h3", UpstreamModel: h3Model, MaxInFlight: 1,
	}, Protocol: "minimax"}
	svc, bills := officialMediaTestService(t, "video_generation", "video_768p_second", target)
	principal := Principal{OrgID: "org", UserID: "subject"}
	const id = "00000000000000000000000000000062"
	digest := sha256.Sum256([]byte("synthetic h3 prompt"))
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		switch req.Method + " " + req.URL.Path {
		case "POST /v2/video_generation":
			return h3TestResponse(200, `{"task_id":"`+h3JobID+`"}`), nil
		case "GET /v2/query/video_generation/" + h3JobID:
			return h3MockSuccess(), nil
		case "GET /mock/output.mp4":
			return &http.Response{StatusCode: 200, ContentLength: (22 << 20) + 1, Body: http.NoBody}, nil
		default:
			t.Fatalf("unexpected provider call %s %s", req.Method, req.URL.Path)
			return nil, nil
		}
	})
	if _, created, err := svc.BeginOfficialMedia(id, principal, digest, "media", "video_generation", true); !created || err != nil {
		t.Fatalf("admission = %t, %v", created, err)
	}
	svc.RunOfficialMedia(t.Context(), principal, "media", "video_generation", OfficialInput{Text: "An empty finish line."}, id)
	job, err := svc.LookupOfficialMedia(id, principal)
	if err != nil || job == nil || job.Status != "failed" || job.Failure == nil ||
		job.Failure.Code != "video_result_too_large" || len(job.Result) != 0 {
		t.Fatalf("oversized result job = %+v err=%v", job, err)
	}
	if bills.reservation.RequestID != id || bills.release.RequestID != id || bills.settlement.RequestID != "" {
		t.Fatalf("oversized video was billed or hold was not released: %+v", bills)
	}
}

func TestOfficialMiniMaxVideoUnknownSubmissionCannotBeReplayed(t *testing.T) {
	target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{
		ID: "provider-h3", UpstreamModel: h3Model, MaxInFlight: 1,
	}, Protocol: "minimax"}
	svc, bills := officialMediaTestService(t, "video_generation", "video_768p_second", target)
	principal := Principal{OrgID: "org", UserID: "subject"}
	const id = "00000000000000000000000000000052"
	digest := sha256.Sum256([]byte("synthetic h3 prompt"))
	calls := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Method != http.MethodPost || req.URL.Path != "/v2/video_generation" {
			t.Fatalf("unexpected provider call %s %s", req.Method, req.URL.Path)
		}
		raw, err := svc.officialJournal.disk.Read()
		if err != nil || !strings.Contains(string(raw["media-"+id]), "routeVersion") {
			t.Fatalf("missing durable submission marker: %v", err)
		}
		return nil, context.DeadlineExceeded
	})
	if _, created, err := svc.BeginOfficialMedia(id, principal, digest, "media", "video_generation", true); !created || err != nil {
		t.Fatalf("admission = %t, %v", created, err)
	}
	svc.RunOfficialMedia(t.Context(), principal, "media", "video_generation", OfficialInput{Text: "An empty finish line."}, id)
	if calls != 1 || bills.release.RequestID != id || bills.settlement.RequestID != "" {
		t.Fatalf("ambiguous submission: calls=%d billing=%+v", calls, bills)
	}
	restarted := NewService(svc.cfg, nil, nil)
	restarted.officialJournal.mu.Lock()
	restarted.pruneOfficialJournal(time.Now().Add(time.Hour))
	restarted.officialJournal.mu.Unlock()
	job, created, err := restarted.BeginOfficialMedia(id, principal, digest, "media", "video_generation", true)
	if err != nil || created || job == nil || job.Status != "failed" ||
		job.Failure == nil || job.Failure.Code != "upstream_submission_unknown" {
		t.Fatalf("ambiguous replay = %+v, %t, %v", job, created, err)
	}
}

func TestOfficialMiniMaxVideoRejectsUnexpectedResultBeforeDownload(t *testing.T) {
	cases := []struct {
		name   string
		change func(*minimaxVideoTask)
	}{
		{"unsafe_origin", func(task *minimaxVideoTask) { task.Content.URL = "https://cdn.hailuoai.com.invalid/movie.mp4" }},
		{"credentials_in_url", func(task *minimaxVideoTask) { task.Content.URL = "https://user:pass@cdn.hailuoai.com/movie.mp4" }},
		{"unknown_usage", func(task *minimaxVideoTask) { task.Usage.OutputSeconds = nil }},
		{"usage_above_reservation", func(task *minimaxVideoTask) {
			task.Duration = 6
			task.Usage.OutputSeconds = &task.Duration
		}},
		{"unrequested_resolution", func(task *minimaxVideoTask) { task.Resolution = "2K" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			native := nativeUpstream{client: &http.Client{Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				t.Fatalf("invalid result triggered download: %s", req.URL.Host)
				return nil, nil
			})}}
			seconds := 5
			task := minimaxVideoTask{Duration: seconds, Resolution: "768P", Ratio: "16:9"}
			task.Content.URL = h3TestURL
			task.Usage.OutputSeconds = &seconds
			tc.change(&task)
			_, _, err := native.minimaxVideoResult(t.Context(), task, OfficialVideoOptions{
				DurationSeconds: 5, Resolution: "768P", AspectRatio: "16:9",
			})
			if err == nil {
				t.Fatal("invalid result was accepted")
			}
		})
	}
}

func TestOfficialMiniMaxVideoCapsResultBytesAndDoesNotFollowRedirects(t *testing.T) {
	cases := []struct {
		name     string
		response *http.Response
	}{
		{"oversized", &http.Response{StatusCode: 200, ContentLength: maxOfficialVideoBytes + 1, Body: http.NoBody}},
		{"redirect", &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://cdn.hailuoai.com/other.mp4"}}, Body: http.NoBody}},
		{"wrong_content_type", h3TestResponse(200, "not a video")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			client := newOfficialHTTPClient()
			client.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.String() != h3TestURL {
					t.Fatalf("gateway followed a result redirect")
				}
				return tc.response, nil
			})
			native := nativeUpstream{client: client}
			if _, err := native.downloadMinimaxVideo(t.Context(), h3TestURL); err == nil {
				t.Fatal("invalid video download was accepted")
			}
		})
	}
}

func h3TestResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}
}

func h3MockSuccess() *http.Response {
	return h3TestResponse(200, `{"task":{"id":"`+h3JobID+`","model":"MiniMax-H3","status":"succeeded","content":{"url":"`+h3TestURL+`"},"duration":5,"resolution":"768P","ratio":"16:9","usage":{"output_seconds":5}}}`)
}

func TestOfficialMiniMaxVideoResumesTaskWithoutResubmission(t *testing.T) {
	target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{
		ID: "provider-h3", UpstreamModel: h3Model, MaxInFlight: 1,
	}, Protocol: "minimax"}
	svc, originalBills := officialMediaTestService(t, "video_generation", "video_768p_second", target)
	principal := Principal{OrgID: "org", UserID: "subject", AppID: "video-studio"}
	jobID := "00000000000000000000000000000042"
	digest := sha256.Sum256([]byte("synthetic h3 prompt"))
	input := OfficialInput{Text: "A paper sailboat crossing a blue pond."}
	checkCtx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Header.Get("Authorization") != "Bearer mock-key" {
			t.Fatalf("expected managed credential on MiniMax API request")
		}
		switch req.Method + " " + req.URL.Path {
		case "POST /v2/video_generation":
			var body struct {
				Model      string `json:"model"`
				Duration   int    `json:"duration"`
				Resolution string `json:"resolution"`
				Ratio      string `json:"ratio"`
				Content    []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			}
			if err := json.NewDecoder(req.Body).Decode(&body); err != nil ||
				body.Model != h3Model || body.Duration != 5 || body.Resolution != "768P" || body.Ratio != "16:9" ||
				len(body.Content) != 1 || body.Content[0].Type != "text" || body.Content[0].Text != input.Text {
				t.Fatalf("invalid Minimax request: %+v (%v)", body, err)
			}
			return h3TestResponse(200, `{"task_id":"`+h3JobID+`"}`), nil
		case "GET /v2/query/video_generation/" + h3JobID:
			raw, err := svc.officialJournal.disk.Read()
			if err != nil || !strings.Contains(string(raw["media-"+jobID]), h3JobID) {
				t.Fatalf("task ID was not durable before polling: %v", err)
			}
			cancel()
			return nil, context.Canceled
		default:
			t.Fatalf("unexpected upstream request: %s %s", req.Method, req.URL.Path)
			return nil, nil
		}
	})
	if _, created, err := svc.BeginOfficialMedia(jobID, principal, digest, "media", "video_generation", true); !created || err != nil {
		t.Fatalf("admission = %t, %v", created, err)
	}
	svc.RunOfficialMedia(checkCtx, principal, "media", "video_generation", input, jobID)
	if calls != 2 || originalBills.reservation.AmountMicros != 50_000 || originalBills.release.RequestID != "" {
		t.Fatalf("before restart: calls=%d billing=%+v", calls, originalBills)
	}

	restarted := NewService(svc.cfg, nil, nil)
	recoveredBilling := &officialBillingStub{}
	restarted.SetBilling(config.BillingEnforce, recoveredBilling)
	restarted.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		switch req.URL.Path {
		case "/v2/query/video_generation/" + h3JobID:
			if req.Method != http.MethodGet {
				t.Fatalf("recovery resubmitted provider job")
			}
			return h3MockSuccess(), nil
		case "/mock/output.mp4":
			if req.URL.String() != h3TestURL || req.Header.Get("Authorization") != "" {
				t.Fatalf("unexpected or authenticated CDN request")
			}
			return h3TestResponse(200, h3TestMP4), nil
		default:
			t.Fatalf("unexpected restart request: %s %s", req.Method, req.URL.Path)
			return nil, nil
		}
	})
	restarted.recoverOfficialVideos(t.Context())
	restarted.recoverOfficialVideos(t.Context())
	deadline := time.Now().Add(time.Second)
	for {
		job, _ := restarted.LookupOfficialMedia(jobID, principal)
		if job == nil || job.Status != "running" || time.Now().After(deadline) {
			break
		}
		time.Sleep(time.Millisecond)
	}
	job, created, lookupErr := restarted.BeginOfficialMedia(jobID, principal, digest, "media", "video_generation", true)
	if lookupErr != nil || job == nil || created || job.Status != "completed" || !strings.Contains(string(job.Result), "video/mp4") {
		t.Fatalf("recovered job = %+v, created=%t, err=%v", job, created, lookupErr)
	}
	if recoveredBilling.reservation.RequestID != "" || recoveredBilling.settlement.UpstreamRequestID != h3JobID ||
		recoveredBilling.settlement.ActualMicros != 50_000 ||
		recoveredBilling.settlement.UsageUnits["video_768p_second"] != 5 {
		t.Fatalf("restart did not settle original reservation with provider usage: %+v", recoveredBilling)
	}
	if other, _ := restarted.LookupOfficialMedia(jobID, Principal{OrgID: "org", UserID: "other"}); other != nil {
		t.Fatal("different requester read video invocation")
	}
}
