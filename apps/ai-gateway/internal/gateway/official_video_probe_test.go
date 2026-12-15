package gateway

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func unverifiedH3ProbeService(t *testing.T) *Service {
	t.Helper()
	svc, _ := newRecoveryTestService(t)
	store := svc.cfg.OfficialModels
	_, err := store.Save(config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "minimax", Name: "MiniMax", Protocol: "minimax",
			Endpoints:   []config.OfficialEndpoint{{ID: "primary", URL: "https://minimax.example"}},
			Credentials: []config.OfficialCredential{{ID: "key", EndpointID: "primary", Label: "Mock"}},
		}},
		Models: []config.OfficialModel{{
			ID: "video", DisplayName: "Video", MaxOutputTokens: 64, Capabilities: []string{"video_generation"},
			Prices: []config.OfficialPrice{{Capability: "video_generation", Unit: "video_768p_second", PointsMicros: 1_000_000}},
			Routes: []config.OfficialRouteConfig{{
				ID: "h3-probe", ChannelID: "minimax", EndpointID: "primary", CredentialID: "key",
				UpstreamModel: h3Model, Capabilities: []string{"video_generation"},
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("key", "probe-test-key", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	return svc
}

func TestMiniMaxAdminProbeRechecksSameProviderTaskAcrossRestart(t *testing.T) {
	svc := unverifiedH3ProbeService(t)
	const routeID = "h3-probe"
	revision := svc.cfg.OfficialModels.Snapshot().Revision
	posts := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodPost || req.URL.Path != "/v2/video_generation" {
			t.Fatalf("initial admin check waited on provider generation: %s %s", req.Method, req.URL.Path)
		}
		posts++
		raw, err := svc.officialJournal.disk.Read()
		if err != nil || len(raw) != 1 {
			t.Fatalf("missing durable admin submission marker: %d %v", len(raw), err)
		}
		return h3TestResponse(200, `{"task_id":"`+h3JobID+`"}`), nil
	})
	if result, err := svc.TestOfficialRouteAtRevision(t.Context(), routeID, "video_generation", &revision); err != nil || result.Status != "running" {
		t.Fatalf("first check = %+v, %v", result, err)
	}
	if posts != 1 {
		t.Fatalf("initial provider submissions = %d", posts)
	}
	raw, diskErr := svc.officialJournal.disk.Read()
	if diskErr != nil || len(raw) != 1 {
		t.Fatalf("probe task was not journaled: %d %v", len(raw), diskErr)
	}
	for _, record := range raw {
		if !strings.Contains(string(record), h3JobID) ||
			strings.Contains(string(record), "probe-test-key") ||
			strings.Contains(string(record), "minimax.example") {
			t.Fatal("admin checkpoint lost task identity or persisted credential data")
		}
	}
	probeCompleted := false
	restarted := NewService(svc.cfg, nil, nil)
	restarted.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodGet {
			t.Fatalf("admin recheck submitted another provider job")
		}
		switch req.URL.Path {
		case "/v2/query/video_generation/" + h3JobID:
			if req.Header.Get("Authorization") != "Bearer probe-test-key" {
				t.Fatal("probe did not use managed credentials")
			}
			if !probeCompleted {
				return h3TestResponse(200, `{"task":{"id":"`+h3JobID+`","model":"MiniMax-H3","status":"running"}}`), nil
			}
			return h3TestResponse(200, `{"task":{"id":"`+h3JobID+`","model":"MiniMax-H3","status":"succeeded","content":{"url":"`+h3TestURL+`"},"duration":4,"resolution":"768P","ratio":"16:9","usage":{"output_seconds":4}}}`), nil
		case "/mock/output.mp4":
			if req.Header.Get("Authorization") != "" {
				t.Fatal("admin check sent the API credential to the CDN")
			}
			return h3TestResponse(200, h3TestMP4), nil
		default:
			t.Fatalf("unexpected probe request to %s", req.URL.Path)
			return nil, nil
		}
	})
	if result, err := restarted.TestOfficialRouteAtRevision(t.Context(), routeID, "video_generation", &revision); err != nil || result.Status != "running" {
		t.Fatalf("recheck = %+v, %v", result, err)
	}
	if _, route, _ := svc.cfg.OfficialModels.Route(routeID); len(route.Verified) != 0 {
		t.Fatal("pending admin task marked the route verified")
	}
	probeCompleted = true
	if result, err := restarted.TestOfficialRouteAtRevision(t.Context(), routeID, "video_generation", &revision); err != nil || result.Status != "verified" {
		t.Fatalf("completed check = %+v, %v", result, err)
	}
	if _, route, _ := svc.cfg.OfficialModels.Route(routeID); len(route.Verified) != 1 || route.Verified[0] != "video_generation" {
		t.Fatal("successful provider result did not verify the route")
	}
}

func TestMiniMaxAdminProbeDoesNotRecreateUnknownSubmissionOnRecheck(t *testing.T) {
	svc := unverifiedH3ProbeService(t)
	revision := svc.cfg.OfficialModels.Snapshot().Revision
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		return nil, context.DeadlineExceeded
	})
	_, failed := svc.TestOfficialRouteAtRevision(t.Context(), "h3-probe", "video_generation", &revision)
	if failed == nil || failed.Code != "upstream_submission_unknown" {
		t.Fatalf("ambiguous admin submission failure=%v", failed)
	}
	restarted := NewService(svc.cfg, nil, nil)
	restarted.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		t.Fatal("admin recheck replayed an ambiguous provider submission")
		return nil, nil
	})
	_, failed = restarted.TestOfficialRouteAtRevision(t.Context(), "h3-probe", "video_generation", &revision)
	if failed == nil || failed.Code != "upstream_submission_unknown" {
		t.Fatalf("reopened ambiguous admin submission failure=%v", failed)
	}
}

func TestMiniMaxAdminProbeCannotVerifyAnEditedModelMapping(t *testing.T) {
	svc := unverifiedH3ProbeService(t)
	store := svc.cfg.OfficialModels
	revision := store.Snapshot().Revision
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		switch req.Method + " " + req.URL.Path {
		case "POST /v2/video_generation":
			return h3TestResponse(200, `{"task_id":"`+h3JobID+`"}`), nil
		case "GET /v2/query/video_generation/" + h3JobID:
			snapshot := store.Snapshot()
			snapshot.Models[0].ID = "updated-model-mapping"
			if _, err := store.Save(snapshot); err != nil {
				t.Fatal(err)
			}
			return h3TestResponse(200, `{"task":{"id":"`+h3JobID+`","model":"MiniMax-H3","status":"succeeded","content":{"url":"`+h3TestURL+`"},"duration":4,"resolution":"768P","ratio":"16:9","usage":{"output_seconds":4}}}`), nil
		case "GET /mock/output.mp4":
			return h3TestResponse(200, h3TestMP4), nil
		default:
			t.Fatalf("unexpected probe request: %s %s", req.Method, req.URL.Path)
			return nil, nil
		}
	})
	if _, failed := svc.TestOfficialRouteAtRevision(t.Context(), "h3-probe", "video_generation", &revision); failed != nil {
		t.Fatal(failed)
	}
	if _, failed := svc.TestOfficialRouteAtRevision(t.Context(), "h3-probe", "video_generation", &revision); failed == nil ||
		failed.Code != "configuration_changed" {
		t.Fatalf("edited model verification = %v", failed)
	}
	model, route, err := store.Route("h3-probe")
	if err != nil || model.ID != "updated-model-mapping" || len(route.Verified) != 0 {
		t.Fatalf("edited route acquired old probe results: verified=%v err=%v", route.Verified, err)
	}
}

func TestMiniMaxAdminProbeWithStaleRevisionCannotResubmitProviderTask(t *testing.T) {
	svc := unverifiedH3ProbeService(t)
	store := svc.cfg.OfficialModels
	initial := store.Snapshot().Revision
	posts := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodPost || req.URL.Path != "/v2/video_generation" {
			t.Fatalf("unexpected provider request %s %s", req.Method, req.URL.Path)
		}
		posts++
		return h3TestResponse(200, `{"task_id":"`+h3JobID+`"}`), nil
	})
	start, failed := svc.TestOfficialRouteAtRevision(t.Context(), "h3-probe", "video_generation", &initial)
	if failed != nil || start.Status != "running" {
		t.Fatalf("could not start probe: %+v %v", start, failed)
	}
	changed := store.Snapshot()
	changed.Channels[0].Endpoints[0].URL = "https://replacement.example"
	if _, err := store.Save(changed); err != nil {
		t.Fatal(err)
	}
	_, failed = svc.TestOfficialRouteAtRevision(t.Context(), "h3-probe", "video_generation", &initial)
	if failed == nil || failed.Status != http.StatusConflict || failed.Code != "configuration_changed" {
		t.Fatalf("stale operator poll = %v", failed)
	}
	if posts != 1 {
		t.Fatalf("operator poll started %d upstream video generations", posts)
	}
}

func TestMiniMaxAdminProbeRequiresPinnedRevision(t *testing.T) {
	svc := unverifiedH3ProbeService(t)
	calls := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		return h3TestResponse(200, `{"task_id":"`+h3JobID+`"}`), nil
	})
	for _, capability := range []string{"video_generation", ""} {
		_, failed := svc.TestOfficialRoute(t.Context(), "h3-probe", capability)
		if failed == nil || failed.Code != "route_test_revision_required" {
			t.Errorf("unbound probe for %q = %v", capability, failed)
		}
	}
	if calls != 0 {
		t.Fatalf("unbound probes dispatched %d provider requests", calls)
	}
}
