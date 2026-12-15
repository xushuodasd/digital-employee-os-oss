package config

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func publishedOfficialChat(t *testing.T, backup bool) *OfficialStore {
	t.Helper()
	store, err := OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	snapshot := upstreamSourceConfiguration()
	model := &snapshot.Models[0]
	if backup {
		credential := snapshot.Channels[0].Credentials[0]
		credential.ID = "backup-key"
		snapshot.Channels[0].Credentials = append(snapshot.Channels[0].Credentials, credential)
		route := model.Routes[0]
		route.ID, route.CredentialID, route.UpstreamSourceID = "backup-route", "backup-key", ""
		model.Routes = append(model.Routes, route)
	}
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	for _, route := range model.Routes {
		if err := store.SetCredential(route.CredentialID, "fixture-"+route.CredentialID, store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
		_, target, err := store.Route(route.ID)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.VerifyRoute(route.ID, "chat", target.Version); err != nil {
			t.Fatal(err)
		}
	}
	snapshot = store.Snapshot()
	snapshot.Models[0].Enabled = true
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	return store
}

func TestOfficialCredentialSavePreservesLiveRoutes(t *testing.T) {
	t.Run("same credential is idempotent", func(t *testing.T) {
		store := publishedOfficialChat(t, false)
		before := store.Snapshot()
		_, target, err := store.Route("mapping-route")
		if err != nil || !slices.Contains(target.Verified, "chat") {
			t.Fatalf("fixture must have a verified route: %v", err)
		}
		if err := store.SetCredential("credential", "fixture-credential", before.Revision); err != nil {
			t.Fatal(err)
		}
		_, saved, err := store.Route("mapping-route")
		if err != nil || store.Snapshot().Revision != before.Revision || saved.Version != target.Version ||
			!slices.Contains(saved.Verified, "chat") {
			t.Fatalf("same key must preserve revision and verification: %v", err)
		}
	})
	t.Run("last verified route blocks rotation", func(t *testing.T) {
		store := publishedOfficialChat(t, false)
		before := store.Snapshot().Revision
		if err := store.SetCredential("credential", "fixture-rotated", before); !errors.Is(err, ErrOfficialRotationBlocked) {
			t.Fatalf("rotation must preserve the only verified route: %v", err)
		}
		_, saved, err := store.Route("mapping-route")
		if err != nil || store.Snapshot().Revision != before || saved.APIKey != "fixture-credential" ||
			!slices.Contains(saved.Verified, "chat") {
			t.Fatalf("blocked rotation must leave the previous route callable: %v", err)
		}
	})
	t.Run("verified backup permits rotation", func(t *testing.T) {
		store := publishedOfficialChat(t, true)
		if err := store.SetCredential("credential", "fixture-rotated", store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
		_, saved, err := store.Route("mapping-route")
		if err != nil || saved.APIKey != "fixture-rotated" || len(saved.Verified) != 0 {
			t.Fatalf("changed key needs its own probe: %v", err)
		}
		_, routes, _, _ := store.Model("mapping")
		if len(routes) != 1 || routes[0].ID != "backup-route" || !slices.Contains(routes[0].Verified, "chat") {
			t.Fatal("the same model needs to remain available through its verified backup")
		}
	})
	t.Run("a copy of the current key is not an independent backup", func(t *testing.T) {
		store := publishedOfficialChat(t, true)
		if err := store.SetCredential("backup-key", "fixture-credential", store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
		_, backup, err := store.Route("backup-route")
		if err != nil {
			t.Fatal(err)
		}
		if err := store.VerifyRoute(backup.ID, "chat", backup.Version); err != nil {
			t.Fatal(err)
		}
		before := store.Snapshot().Revision
		if err := store.SetCredential("credential", "fixture-rotated", before); !errors.Is(err, ErrOfficialRotationBlocked) {
			t.Fatalf("rotation must require a backup signed with a different key: %v", err)
		}
		if store.Snapshot().Revision != before {
			t.Fatal("blocked rotation changed the revision")
		}
	})
}

func TestOfficialCredentialRotationAcrossChannels(t *testing.T) {
	const previousKey = "fixture-credential"
	for _, tc := range []struct {
		name    string
		url     string
		key     string
		wantErr error
	}{
		{name: "shared key at the same origin", url: "https://gateway.example/v1", key: previousKey, wantErr: ErrOfficialRotationBlocked},
		{name: "shared key at an alias origin", url: "https://alias.example/v1", key: previousKey, wantErr: ErrOfficialRotationBlocked},
		{name: "independent key at an alias origin", url: "https://alias.example/v1", key: "fixture-backup-key"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := publishedOfficialChat(t, false)
			snapshot := store.Snapshot()
			snapshot.Channels = append(snapshot.Channels, OfficialChannel{
				ID: "backup-provider", Name: "Backup provider", Protocol: "openai_compatible",
				Endpoints:   []OfficialEndpoint{{ID: "backup-origin", URL: tc.url}},
				Credentials: []OfficialCredential{{ID: "backup-key", Label: "Backup key", EndpointID: "backup-origin"}},
			})
			model := &snapshot.Models[0]
			model.Routes = append(model.Routes, OfficialRouteConfig{
				ID: "backup-route", ChannelID: "backup-provider", EndpointID: "backup-origin", CredentialID: "backup-key",
				UpstreamModel: "deepseek/flash", Capabilities: []string{"chat"},
			})
			if _, err := store.Save(snapshot); err != nil {
				t.Fatal(err)
			}
			if err := store.SetCredential("backup-key", tc.key, store.Snapshot().Revision); err != nil {
				t.Fatal(err)
			}
			_, backup, err := store.Route("backup-route")
			if err != nil {
				t.Fatal(err)
			}
			if err := store.VerifyRoute(backup.ID, "chat", backup.Version); err != nil {
				t.Fatal(err)
			}

			before := store.Snapshot().Revision
			if err := store.SetCredential("credential", "fixture-rotated", before); !errors.Is(err, tc.wantErr) {
				t.Fatalf("rotation error = %v, want %v", err, tc.wantErr)
			}
			if tc.wantErr != nil {
				_, primary, err := store.Route("mapping-route")
				if err != nil || store.Snapshot().Revision != before || primary.APIKey != previousKey ||
					!slices.Contains(primary.Verified, "chat") {
					t.Fatalf("blocked rotation must preserve the revision and primary route: %v", err)
				}
				return
			}
			_, routes, _, _ := store.Model("mapping")
			if len(routes) != 1 || routes[0].ID != "backup-route" || !slices.Contains(routes[0].Verified, "chat") {
				t.Fatal("successful rotation must leave the independent backup available")
			}
		})
	}
}

func TestOfficialSaveRequiresCompletePublishedChatPricing(t *testing.T) {
	future := time.Now().Add(time.Hour)
	later := future.Add(time.Hour)
	input := OfficialPrice{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 900}
	output := OfficialPrice{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 0}
	call := OfficialPrice{Capability: "chat", Unit: "call", PointsMicros: 600}
	withStart := func(price OfficialPrice, date *time.Time) OfficialPrice {
		price.EffectiveAt = date
		return price
	}
	for _, tc := range []struct {
		name   string
		prices []OfficialPrice
		valid  bool
	}{
		{name: "missing all"},
		{name: "missing output", prices: []OfficialPrice{input}},
		{name: "missing input", prices: []OfficialPrice{output}},
		{name: "future-only pair", prices: []OfficialPrice{withStart(input, &future), withStart(output, &future)}},
		{name: "future partial pair", prices: []OfficialPrice{input, withStart(output, &future)}},
		{name: "future incomplete addition to flat fee", prices: []OfficialPrice{call, withStart(input, &future), withStart(output, &later)}},
		{name: "explicit zero output", prices: []OfficialPrice{input, output}, valid: true},
		{name: "complete existing pair with scheduled update", prices: []OfficialPrice{input, output, withStart(input, &future)}, valid: true},
		{name: "flat fee", prices: []OfficialPrice{call}, valid: true},
		{name: "future complete addition to flat fee", prices: []OfficialPrice{call, withStart(input, &future), withStart(output, &future)}, valid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := publishedOfficialChat(t, false)
			snapshot := store.Snapshot()
			snapshot.Models[0].Prices = tc.prices
			_, err := store.Save(snapshot)
			if tc.valid && err != nil {
				t.Fatal(err)
			}
			if !tc.valid && (!errors.Is(err, ErrOfficialIncompletePricing) || store.Snapshot().Revision != snapshot.Revision) {
				t.Fatalf("invalid prices must be rejected without changing the revision: %v", err)
			}
		})
	}
}

func TestOfficialSaveAllowsUnchangedLegacyChatPricesWhileRequiringRepairs(t *testing.T) {
	store := publishedOfficialChat(t, false)
	legacy := store.state
	legacy.Snapshot = store.Snapshot()
	legacy.Snapshot.Models[0].Prices = legacy.Snapshot.Models[0].Prices[:1]
	if err := store.persist(legacy); err != nil {
		t.Fatal(err)
	}
	store, err := OpenOfficialStore(store.path, base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	configuration := store.Snapshot()
	configuration.Channels[0].Name = "Renamed supplier"
	if _, err := store.Save(configuration); err != nil {
		t.Fatalf("unchanged legacy chat prices must not block an unrelated edit: %v", err)
	}
	configuration = store.Snapshot()
	configuration.Models[0].Prices[0].PointsMicros++
	if _, err := store.Save(configuration); !errors.Is(err, ErrOfficialIncompletePricing) {
		t.Fatalf("editing an incomplete legacy fee must require a complete replacement: %v", err)
	}
	configuration.Models[0].Prices = append(configuration.Models[0].Prices, OfficialPrice{
		Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 0,
	})
	if _, err := store.Save(configuration); err != nil {
		t.Fatalf("explicit zero completes the repaired legacy price: %v", err)
	}
}

func upstreamSourceConfiguration() OfficialSnapshot {
	return OfficialSnapshot{
		Channels: []OfficialChannel{{
			ID: "provider", Name: "Provider", Protocol: "openai_compatible",
			Endpoints:   []OfficialEndpoint{{ID: "origin", URL: "https://gateway.example/v1"}},
			Credentials: []OfficialCredential{{ID: "credential", Label: "API key", EndpointID: "origin"}},
			UpstreamModels: []OfficialUpstreamModel{{
				ID: "flash", EndpointID: "origin", CredentialID: "credential", UpstreamModel: "deepseek/flash",
				Prices: []OfficialCost{{Capability: "chat", Unit: "input_tokens_1k", CostMicros: 123, Currency: "CNY"}},
			}},
		}},
		Models: []OfficialModel{{
			ID: "mapping", DisplayName: "Mapping", Capabilities: []string{"chat"},
			Prices: []OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 400},
				{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 0}},
			Routes: []OfficialRouteConfig{{
				ID: "mapping-route", ChannelID: "provider", EndpointID: "origin", CredentialID: "credential",
				UpstreamModel: "deepseek/flash", UpstreamSourceID: "flash", Capabilities: []string{"chat"},
				Prices: []OfficialCost{{Capability: "chat", Unit: "input_tokens_1k", CostMicros: 800, Currency: "CNY"}},
			}},
		}},
	}
}

func TestOfficialUpstreamModelSourceRejectsBrokenLinks(t *testing.T) {
	for name, mutate := range map[string]func(*OfficialSnapshot){
		"source removed":      func(s *OfficialSnapshot) { s.Channels[0].UpstreamModels = nil },
		"mismatched model":    func(s *OfficialSnapshot) { s.Models[0].Routes[0].UpstreamModel = "different/flash" },
		"mismatched endpoint": func(s *OfficialSnapshot) { s.Channels[0].UpstreamModels[0].EndpointID = "other" },
		"unknown credential":  func(s *OfficialSnapshot) { s.Channels[0].UpstreamModels[0].CredentialID = "missing" },
		"invalid call pricing": func(s *OfficialSnapshot) {
			s.Channels[0].UpstreamModels[0].Prices[0].Capability = "unsupported"
			s.Channels[0].UpstreamModels[0].Prices[0].Unit = "call"
		},
		"duplicate source binding": func(s *OfficialSnapshot) {
			duplicate := s.Channels[0].UpstreamModels[0]
			duplicate.ID = "other-id"
			s.Channels[0].UpstreamModels = append(s.Channels[0].UpstreamModels, duplicate)
		},
		"duplicate source ID": func(s *OfficialSnapshot) {
			duplicate := s.Channels[0].UpstreamModels[0]
			duplicate.UpstreamModel = "different/flash"
			s.Channels[0].UpstreamModels = append(s.Channels[0].UpstreamModels, duplicate)
		},
		"duplicate price": func(s *OfficialSnapshot) {
			prices := &s.Channels[0].UpstreamModels[0].Prices
			*prices = append(*prices, (*prices)[0])
		},
	} {
		t.Run(name, func(t *testing.T) {
			snapshot := upstreamSourceConfiguration()
			mutate(&snapshot)
			if err := validateOfficial(&snapshot); !errors.Is(err, ErrOfficialConfig) {
				t.Fatalf("got %v, want invalid configuration", err)
			}
		})
	}
}

func TestOfficialUpstreamModelConcurrencyDefaultAndBounds(t *testing.T) {
	for _, tc := range []struct {
		name        string
		limit, want int
		invalid     bool
	}{
		{name: "default", want: DefaultOfficialMaxInFlight},
		{name: "minimum", limit: 1, want: 1},
		{name: "maximum", limit: 10000, want: 10000},
		{name: "negative", limit: -1, invalid: true},
		{name: "above maximum", limit: 10001, invalid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snapshot := upstreamSourceConfiguration()
			source := &snapshot.Channels[0].UpstreamModels[0]
			source.MaxInFlight = tc.limit
			err := validateOfficial(&snapshot)
			if tc.invalid {
				if !errors.Is(err, ErrOfficialConfig) {
					t.Fatalf("got %v, want invalid configuration", err)
				}
				return
			}
			if err != nil || source.MaxInFlight != tc.want {
				t.Fatalf("source concurrency = %d, error = %v, want %d", source.MaxInFlight, err, tc.want)
			}
		})
	}
}

func TestOfficialUpstreamModelSourcePricingSurvivesStoreReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "models.json")
	key := base64.StdEncoding.EncodeToString(make([]byte, 32))
	store, err := OpenOfficialStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	initial := upstreamSourceConfiguration()
	snapshot, err := store.Save(OfficialSnapshot{Channels: initial.Channels})
	if err != nil {
		t.Fatal(err)
	}
	if len(snapshot.Channels[0].UpstreamModels) != 1 || len(snapshot.Models) != 0 {
		t.Fatal("a supplier source should save before any mapping is created")
	}
	if err := store.SetCredential("credential", "fake-test-source-key", snapshot.Revision); err != nil {
		t.Fatal(err)
	}
	snapshot = store.Snapshot()
	snapshot.Models = initial.Models
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	_, verifiedTarget, err := store.Route("mapping-route")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.VerifyRoute("mapping-route", "chat", verifiedTarget.Version); err != nil {
		t.Fatal(err)
	}
	snapshot = store.Snapshot()
	snapshot.Models[0].Enabled = true
	snapshot.Channels[0].UpstreamModels[0].Prices[0].CostMicros = 251
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}

	reopened, err := OpenOfficialStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	model, routes, _, found := reopened.Model("mapping")
	if !found || len(routes) != 1 || len(routes[0].Prices) != 1 ||
		routes[0].Prices[0].CostMicros != 251 || len(routes[0].Verified) != 1 {
		t.Fatal("updated shared price or route verification not retained")
	}
	if model.Prices[0].PointsMicros != 400 || model.Routes[0].Prices[0].CostMicros != 800 ||
		model.Routes[0].UpstreamSourceID != "flash" {
		t.Fatalf("changing shared prices changed the stored mapping: %+v", model)
	}

	snapshot = reopened.Snapshot()
	snapshot.Channels[0].UpstreamModels[0].Prices = nil
	if _, err := reopened.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	_, routes, _, _ = reopened.Model("mapping")
	if len(routes) != 1 || len(routes[0].Prices) != 0 {
		t.Fatal("an empty linked source must not fall back to inline quotes")
	}

	snapshot = reopened.Snapshot()
	snapshot.Models[0].Routes[0].UpstreamSourceID = ""
	snapshot.Channels[0].UpstreamModels[0].MaxInFlight = 3
	if _, err := reopened.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	_, routes, _, _ = reopened.Model("mapping")
	if len(routes) != 1 || routes[0].UpstreamSourceID != "" ||
		routes[0].UpstreamCapacitySourceID != "flash" || routes[0].UpstreamMaxInFlight != 3 ||
		len(routes[0].Prices) != 1 || routes[0].Prices[0].CostMicros != 800 {
		t.Fatal("matching inline route did not retain its prices while sharing the upstream limit")
	}
}

func TestOfficialModelContextTokens(t *testing.T) {
	for _, tc := range []struct {
		name      string
		input     string
		want      string
		wantError bool
	}{
		{name: "omitted", input: "{}"},
		{name: "zero", input: `{"contextTokens":0}`},
		{name: "minimum", input: `{"contextTokens":1}`, want: "1"},
		{name: "maximum", input: `{"contextTokens":4194304}`, want: "4194304"},
		{name: "negative", input: `{"contextTokens":-1}`, wantError: true},
		{name: "above maximum", input: `{"contextTokens":4194305}`, wantError: true},
		{name: "fractional", input: `{"contextTokens":1.5}`, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model := OfficialModel{ID: "chat", DisplayName: "Chat", Capabilities: []string{"chat"}}
			err := json.Unmarshal([]byte(tc.input), &model)
			snapshot := OfficialSnapshot{Models: []OfficialModel{model}}
			if err == nil {
				err = validateOfficial(&snapshot)
			}
			if (err != nil) != tc.wantError {
				t.Fatalf("configuration error = %v, want error %t", err, tc.wantError)
			}
			if tc.wantError {
				return
			}
			data, err := json.Marshal(snapshot.Models[0])
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(data, &fields); err != nil {
				t.Fatal(err)
			}
			if got := string(fields["contextTokens"]); got != tc.want {
				t.Fatalf("contextTokens = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestOfficialCredentialRetainsBindingAcrossRevision(t *testing.T) {
	store, err := OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	initial := OfficialSnapshot{Channels: []OfficialChannel{{ID: "provider", Name: "Provider", Protocol: "deepseek",
		Endpoints:   []OfficialEndpoint{{ID: "origin", URL: "https://first.example"}},
		Credentials: []OfficialCredential{{ID: "credential", Label: "Credential", EndpointID: "origin"}},
	}}}
	current, err := store.Save(initial)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("credential", "fake-test-key", current.Revision); err != nil {
		t.Fatal(err)
	}
	before := store.Snapshot()
	changed := store.Snapshot()
	changed.Channels[0].Endpoints[0].URL = "https://second.example"
	updated, err := store.Save(changed)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Channels[0].Credentials[0].Configured {
		t.Fatal("a new endpoint must not inherit the old API key")
	}
	if err := store.SetCredential("credential", "fake-test-replacement", before.Revision); !errors.Is(err, ErrOfficialRevision) {
		t.Fatalf("a stale editor must not bind a credential to a new origin, got %v", err)
	}
}
