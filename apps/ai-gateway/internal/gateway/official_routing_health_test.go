package gateway

import (
	"encoding/base64"
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

func TestOfficialHealthReportsProductionObservationsSeparatelyFromVerification(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	channel := config.OfficialChannel{
		ID: "relay", Name: "Relay", Protocol: "openai_compatible",
		Endpoints:   []config.OfficialEndpoint{{ID: "base", URL: "https://relay.example"}},
		Credentials: []config.OfficialCredential{{ID: "key", Label: "Key", EndpointID: "base"}},
	}
	route := config.OfficialRouteConfig{ID: "route", ChannelID: "relay", EndpointID: "base", CredentialID: "key", UpstreamModel: "test-model", Capabilities: []string{"chat"}}
	model := config.OfficialModel{
		ID: "model", DisplayName: "Model", Capabilities: []string{"chat"}, Routes: []config.OfficialRouteConfig{route},
		Prices: []config.OfficialPrice{{Capability: "chat", Unit: "call", PointsMicros: 1}},
	}
	if _, err = store.Save(config.OfficialSnapshot{Channels: []config.OfficialChannel{channel}, Models: []config.OfficialModel{model}}); err != nil {
		t.Fatal(err)
	}
	if err = store.SetCredential("key", "fixture-only", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	_, target, err := store.Route(route.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.VerifyRoute(route.ID, "chat", target.Version); err != nil {
		t.Fatal(err)
	}
	routing := newOfficialRouting()
	type healthJSON struct {
		State                string   `json:"state"`
		RuntimeObserved      bool     `json:"runtimeObserved"`
		FirstTokenObserved   bool     `json:"firstTokenObserved"`
		SuccessRate          *float64 `json:"successRate"`
		FirstTokenMs         *int64   `json:"firstTokenMs"`
		VerifiedCapabilities []string `json:"verifiedCapabilities"`
	}
	health := func() healthJSON {
		t.Helper()
		items := routing.health(store, store.Snapshot())
		if len(items) != 1 {
			t.Fatalf("expected one route, got %v", items)
		}
		raw, err := json.Marshal(items[0])
		if err != nil {
			t.Fatal(err)
		}
		var result healthJSON
		if err := json.Unmarshal(raw, &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	draft := health()
	if draft.State != "untested" || draft.RuntimeObserved || draft.FirstTokenObserved || !slices.Equal(draft.VerifiedCapabilities, []string{"chat"}) {
		t.Fatalf("verified draft health: %+v", draft)
	}
	published := store.Snapshot()
	published.Models[0].Enabled = true
	if _, err = store.Save(published); err != nil {
		t.Fatal(err)
	}
	if release, ok := routing.acquireProbe(target); !ok {
		t.Fatal("could not reserve probe")
	} else if release != nil {
		release()
	}
	untested := health()
	if untested.RuntimeObserved || untested.FirstTokenObserved || untested.SuccessRate == nil || *untested.SuccessRate != 0 || untested.FirstTokenMs == nil {
		t.Fatalf("new route should preserve numeric wire fields without a seed: %+v", untested)
	}
	observe, ok := routing.acquire(target)
	if !ok {
		t.Fatal("could not reserve enabled route")
	}
	observe(0, &UpstreamError{Kind: kindServer})
	failed := health()
	if !failed.RuntimeObserved || failed.FirstTokenObserved || failed.SuccessRate == nil || *failed.SuccessRate != 0 {
		t.Fatalf("first failed call should report zero success with no latency: %+v", failed)
	}
	observe, ok = routing.acquire(target)
	if !ok {
		t.Fatal("could not reserve enabled route")
	}
	observe(500*time.Microsecond, nil)
	sampled := health()
	if !sampled.RuntimeObserved || !sampled.FirstTokenObserved || sampled.SuccessRate == nil || *sampled.SuccessRate != 0.5 || sampled.FirstTokenMs == nil || *sampled.FirstTokenMs != 0 {
		t.Fatalf("sampled route should report its success rate and rounded latency: %+v", sampled)
	}
	// A coarse clock can report an instant response as exactly zero; that is
	// still an observation and must not be confused with "never measured".
	routing = newOfficialRouting()
	observe, ok = routing.acquire(target)
	if !ok {
		t.Fatal("could not reserve enabled route")
	}
	observe(0, nil)
	instant := health()
	if !instant.RuntimeObserved || !instant.FirstTokenObserved || instant.SuccessRate == nil || *instant.SuccessRate != 1 {
		t.Fatalf("zero-duration response should count as a first-token observation: %+v", instant)
	}
	published = store.Snapshot()
	published.Models[0].Enabled = false
	if _, err = store.Save(published); err != nil {
		t.Fatal(err)
	}
	if draft := health(); draft.RuntimeObserved || draft.FirstTokenObserved {
		t.Fatalf("draft should suppress previous observations: %+v", draft)
	}
}
