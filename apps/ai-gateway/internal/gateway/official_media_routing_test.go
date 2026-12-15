package gateway

import (
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

func officialMediaTestService(t *testing.T, capability, unit string, targets ...config.OfficialTarget) (*Service, *officialBillingStub) {
	t.Helper()
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "official.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	model := config.OfficialModel{
		ID: "media", DisplayName: "Media", MaxOutputTokens: 256,
		Capabilities: []string{capability},
		Prices:       []config.OfficialPrice{{Capability: capability, Unit: unit, PointsMicros: 1_000_000}},
	}
	var channels []config.OfficialChannel
	for _, target := range targets {
		channelID, credentialID := target.Protocol, target.Protocol+"-key"
		channels = append(channels, config.OfficialChannel{
			ID: channelID, Name: channelID, Protocol: target.Protocol,
			Endpoints:   []config.OfficialEndpoint{{ID: "primary", URL: "https://" + channelID + ".example"}},
			Credentials: []config.OfficialCredential{{ID: credentialID, EndpointID: "primary", Label: credentialID}},
		})
		model.Routes = append(model.Routes, config.OfficialRouteConfig{
			ID: target.ID, ChannelID: channelID, EndpointID: "primary", CredentialID: credentialID,
			UpstreamModel: target.UpstreamModel, Capabilities: []string{capability}, MaxInFlight: target.MaxInFlight,
		})
	}
	if _, err := store.Save(config.OfficialSnapshot{Models: []config.OfficialModel{model}, Channels: channels}); err != nil {
		t.Fatal(err)
	}
	for _, channel := range channels {
		if err := store.SetCredential(channel.Credentials[0].ID, "mock-key", store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
	}
	for _, route := range model.Routes {
		_, target, err := store.Route(route.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.VerifyRoute(route.ID, capability, target.Version); err != nil {
			t.Fatal(err)
		}
	}
	snapshot := store.Snapshot()
	snapshot.Models[0].Enabled = true
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	service := NewService(config.Config{Currency: "CNY", RequestTimeout: officialInvocationTimeout, OfficialModels: store}, nil, nil)
	bills := &officialBillingStub{}
	service.SetBilling(config.BillingEnforce, bills)
	return service, bills
}

func TestOfficialMediaSkipsIncompatibleGLMRouteBeforeDispatch(t *testing.T) {
	glm := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{ID: "a-glm", UpstreamModel: "glm-asr-2512", MaxInFlight: 2}, Protocol: "glm"}
	openai := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{ID: "z-openai", UpstreamModel: "gpt-4o-transcribe", MaxInFlight: 1}, Protocol: "openai"}
	input := officialProbe("transcription")
	wav := append(probeWAV(), make([]byte, 30*32_000)...)
	binary.LittleEndian.PutUint32(wav[4:], uint32(len(wav)-8))
	binary.LittleEndian.PutUint32(wav[40:], uint32(len(wav)-44))
	input.Attachments[0].Data = wav
	principal := Principal{OrgID: "tenant", UserID: "owner"}

	svc, bills := officialMediaTestService(t, "transcription", "minute", glm, openai)
	_, routes, _, _ := svc.cfg.OfficialModels.Model("media")
	ordered := svc.official.order(routes, "transcription")
	if ordered[0].ID != glm.ID || ordered[1].ID != openai.ID {
		t.Fatalf("test expected GLM before OpenAI, got %v and %v", ordered[0].ID, ordered[1].ID)
	}
	calls := 0
	svc.officialHTTP = &http.Client{Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.Hostname() != "openai.example" || req.URL.Path != "/v1/audio/transcriptions" {
			t.Fatalf("unexpected upstream %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"text":"complete transcript"}`))}, nil
	})}
	if preflight := svc.ValidateOfficialMediaInput("media", "transcription", input); preflight != nil {
		t.Fatal(preflight)
	}
	result, failed := svc.InvokeOfficialMedia(t.Context(), principal, "media", "transcription", input, "fallback")
	if failed != nil || calls != 1 || result.Result.(MediaOutput).Text != "complete transcript" ||
		bills.settlement.ActualMicros == 0 || bills.settlement.UsageUnits["minute"] != 31.0/60 ||
		svc.official.stats(ordered[0]).calls != 0 {
		t.Fatalf("result = %+v, failure = %v, calls = %d, settlement = %+v", result, failed, calls, bills.settlement)
	}

	observe, acquired := svc.official.acquire(ordered[1])
	if !acquired {
		t.Fatal("could not saturate compatible route")
	}
	defer observe(0, nil)
	if preflight := svc.ValidateOfficialMediaInput("media", "transcription", input); preflight != nil {
		t.Fatalf("transient saturation should not invalidate input: %v", preflight)
	}
	if _, failed := svc.InvokeOfficialMedia(t.Context(), principal, "media", "transcription", input, "saturated"); failed == nil || failed.Status != 503 || calls != 1 {
		t.Fatalf("saturated compatible route: failure = %v, provider calls = %d", failed, calls)
	}

	glmOnly, glmBills := officialMediaTestService(t, "transcription", "minute", glm)
	glmOnly.officialHTTP = &http.Client{Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		t.Fatalf("incompatible route was dispatched to %s", req.URL)
		return nil, nil
	})}
	if preflight := glmOnly.ValidateOfficialMediaInput("media", "transcription", input); preflight == nil || preflight.Status != 400 {
		t.Fatalf("incompatible input preflight = %v", preflight)
	}
	if _, failed := glmOnly.InvokeOfficialMedia(t.Context(), principal, "media", "transcription", input, "rejected"); failed == nil || failed.Status != 400 ||
		glmBills.reservation.RequestID != "" {
		t.Fatalf("incompatible input failure = %v, reservation = %+v", failed, glmBills.reservation)
	}
}

func TestOfficialQwenPDFRequiresCompleteResultAndReservesFullPageLimit(t *testing.T) {
	for _, test := range []struct {
		reason string
		pages  int
		good   bool
	}{
		{reason: "stop", pages: 201, good: true},
		{reason: "stop", pages: 257},
		{reason: "length", pages: 201},
		{reason: "content_filter", pages: 201},
	} {
		t.Run(fmt.Sprintf("%s-%d", test.reason, test.pages), func(t *testing.T) {
			target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{ID: "qwen-pdf", UpstreamModel: "qwen4-max"}, Protocol: "qwen"}
			svc, bills := officialMediaTestService(t, "file_parse", "page", target)
			svc.officialHTTP = &http.Client{Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path != qwenMultimodalPath {
					t.Fatalf("unexpected PDF path: %s", req.URL.Path)
				}
				event := fmt.Sprintf(`data: {"request_id":"pdf","output":{"choices":[{"message":{"content":[{"text":"Extracted text"}]},"finish_reason":%q}]},"usage":{"input_tokens":100,"output_tokens":50,"plugins":{"pdf_page_parser":{"count":%d}}}}`, test.reason, test.pages)
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(event + "\n\n"))}, nil
			})}
			principal := Principal{OrgID: "tenant", UserID: "owner"}
			input := OfficialInput{Attachments: []OfficialFile{qwenProbePDF()}}
			result, failed := svc.InvokeOfficialMedia(t.Context(), principal, "media", "file_parse", input, "document")
			if bills.reservation.AmountMicros != 256*10_000 {
				t.Fatalf("Qwen PDF page reservation = %d", bills.reservation.AmountMicros)
			}
			if !test.good {
				if result != nil || failed == nil || failed.Status != 502 || bills.settlement.RequestID != "" {
					t.Fatalf("rejected PDF: result = %+v, failure = %v, settlement = %+v", result, failed, bills.settlement)
				}
				return
			}
			if failed != nil || result.Status != "completed" || result.Usage["page"] != float64(test.pages) ||
				bills.settlement.ActualMicros != int64(test.pages)*10_000 {
				t.Fatalf("successful PDF: result = %+v, failure = %v, settlement = %+v", result, failed, bills.settlement)
			}
		})
	}
}

func TestOfficialMediaHealthCountsRejectedUsage(t *testing.T) {
	for _, tc := range []struct {
		name  string
		pages int
	}{
		{name: "missing pages", pages: 0},
		{name: "over authorized pages", pages: 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const capability = "file_parse"
			target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{
				ID: "ocr-route", UpstreamModel: "glm-ocr", MaxInFlight: 1,
			}, Protocol: "glm"}
			svc, bills := officialMediaTestService(t, capability, "page", target)
			store := svc.cfg.OfficialModels
			_, route, err := store.Route(target.ID)
			if err != nil {
				t.Fatal(err)
			}
			health := func() RouteHealth { return svc.OfficialHealth(store.Snapshot())[0] }
			// The recovered upstream transport must close a half-open circuit even if usage is rejected.
			svc.official.groups[routeGroups(route)[0]] = &circuit{failures: 3, openUntil: time.Now().Add(-time.Minute)}
			if got := health(); got.State != "half_open" {
				t.Fatalf("expected a half-open circuit, got %+v", got)
			}
			pages := tc.pages
			svc.officialHTTP.Transport = officialHTTPFunc(func(*http.Request) (*http.Response, error) {
				return glmTestResponse(fmt.Sprintf(`{"id":"ocr-task","md_results":"Extracted text","data_info":{"num_pages":%d}}`, pages)), nil
			})
			input := officialProbe(capability)
			principal := Principal{OrgID: "tenant", UserID: "owner"}
			invoke := func(id string) (*OfficialResult, *Error) {
				return svc.InvokeOfficialMedia(t.Context(), principal, "media", capability, input, id)
			}
			if result, failure := invoke("rejected-ocr"); result != nil || failure == nil || failure.Code != "invalid_upstream_usage" ||
				bills.settlement.RequestID != "" || bills.release.RequestID != "rejected-ocr" {
				t.Fatalf("rejected usage: result=%+v error=%v settlement=%+v release=%+v", result, failure, bills.settlement, bills.release)
			}
			if got := health(); !got.RuntimeObserved || got.SuccessRate != 0 || got.FirstTokenObserved ||
				got.LastError != "invalid_upstream_usage" || got.State != "closed" || got.RemainingCapacity != 1 {
				t.Fatalf("rejected usage route health: %+v", got)
			}
			pages = 1
			if result, failure := invoke("valid-ocr"); failure != nil || result.Status != "completed" || bills.settlement.RequestID != "valid-ocr" {
				t.Fatalf("valid usage: result=%+v error=%v settlement=%+v", result, failure, bills.settlement)
			}
			if got := health(); got.SuccessRate != .5 || !got.FirstTokenObserved || got.LastError != "" || got.RemainingCapacity != 1 {
				t.Fatalf("route health after valid follow-up: %+v", got)
			}
		})
	}
}
