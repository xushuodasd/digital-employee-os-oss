package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
)

const (
	MaxCompletionTokensField = "max_completion_tokens"
	maxModelAdapters         = 256
	maxModelAdapterBytes     = 512 << 10
	maxModelAdapterRate      = 100_000_000
)

var (
	modelIDPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`)
	upstreamIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,191}$`)
	ErrModelAdapter   = errors.New("invalid model adapter")
)

type ModelAdapter struct {
	ID                        string   `json:"id"`
	DisplayName               string   `json:"displayName"`
	ProviderID                string   `json:"providerId"`
	UpstreamModel             string   `json:"upstreamModel"`
	MaxOutputTokens           int      `json:"maxOutputTokens"`
	MaxTokensField            string   `json:"maxTokensField"`
	TemperatureMode           string   `json:"temperatureMode"`
	DefaultTemperature        *float64 `json:"defaultTemperature,omitempty"`
	InputMicrosPer1K          int64    `json:"inputMicrosPer1K"`
	OutputMicrosPer1K         int64    `json:"outputMicrosPer1K"`
	UpstreamInputMicrosPer1K  int64    `json:"upstreamInputMicrosPer1K"`
	UpstreamOutputMicrosPer1K int64    `json:"upstreamOutputMicrosPer1K"`
}

func (a ModelAdapter) Model() Model {
	return Model{
		ID: a.ID, DisplayName: a.DisplayName, MaxOutputTokens: a.MaxOutputTokens,
		Candidates: []Candidate{{
			Upstream: a.ProviderID, Model: a.UpstreamModel,
			InputMicrosPer1K: a.InputMicrosPer1K, OutputMicrosPer1K: a.OutputMicrosPer1K,
			UpstreamInputMicrosPer1K:  a.UpstreamInputMicrosPer1K,
			UpstreamOutputMicrosPer1K: a.UpstreamOutputMicrosPer1K,
		}},
	}
}

func (a ModelAdapter) validate() error {
	switch {
	case !modelIDPattern.MatchString(a.ID):
		return fmt.Errorf("%w: invalid model id", ErrModelAdapter)
	case a.DisplayName != strings.TrimSpace(a.DisplayName) || len(a.DisplayName) < 1 || len(a.DisplayName) > 128:
		return fmt.Errorf("%w: displayName must contain 1–128 bytes", ErrModelAdapter)
	case strings.TrimSpace(a.ProviderID) != a.ProviderID || len(a.ProviderID) < 1 || len(a.ProviderID) > 128:
		return fmt.Errorf("%w: invalid providerId", ErrModelAdapter)
	case !upstreamIDPattern.MatchString(a.UpstreamModel):
		return fmt.Errorf("%w: invalid upstreamModel", ErrModelAdapter)
	case a.MaxOutputTokens < 1 || a.MaxOutputTokens > 1_048_576:
		return fmt.Errorf("%w: maxOutputTokens must be between 1 and 1048576", ErrModelAdapter)
	case a.MaxTokensField != "max_tokens" && a.MaxTokensField != MaxCompletionTokensField:
		return fmt.Errorf("%w: invalid maxTokensField", ErrModelAdapter)
	}
	switch a.TemperatureMode {
	case "request", "omit":
		if a.DefaultTemperature != nil {
			return fmt.Errorf("%w: defaultTemperature is only allowed in default mode", ErrModelAdapter)
		}
	case "default":
		if a.DefaultTemperature == nil || math.IsNaN(*a.DefaultTemperature) ||
			*a.DefaultTemperature < 0 || *a.DefaultTemperature > 2 {
			return fmt.Errorf("%w: defaultTemperature must be between 0 and 2", ErrModelAdapter)
		}
	default:
		return fmt.Errorf("%w: invalid temperatureMode", ErrModelAdapter)
	}
	for _, rate := range []int64{
		a.InputMicrosPer1K, a.OutputMicrosPer1K, a.UpstreamInputMicrosPer1K, a.UpstreamOutputMicrosPer1K,
	} {
		if rate < 0 || rate > maxModelAdapterRate {
			return fmt.Errorf("%w: prices must be between 0 and %d micros per 1,000 tokens", ErrModelAdapter, maxModelAdapterRate)
		}
	}
	return nil
}

type ModelProvider struct {
	ID string `json:"id"`
}

// ModelAdapters owns the deployment-local settings file and is the only writer.
// Each request sees either the previous settings or a fully persisted update.
type ModelAdapters struct {
	mu        sync.RWMutex
	path      string
	providers map[string]bool
	models    []ModelAdapter
}

func OpenModelAdapters(path string, upstreams []Upstream) (*ModelAdapters, error) {
	adapters := &ModelAdapters{path: path, providers: make(map[string]bool), models: []ModelAdapter{}}
	for _, upstream := range upstreams {
		if upstream.Kind == KindOpenAI && upstream.Enabled {
			adapters.providers[upstream.ID] = true
		}
	}
	file, err := os.Open(path) // #nosec G703 -- store path comes from AI_GATEWAY_MODEL_ADAPTERS_FILE
	if errors.Is(err, os.ErrNotExist) {
		// The first write creates the file. Treat a missing directory as a
		// deployment error so it cannot masquerade as empty settings.
		if info, statErr := os.Stat(filepath.Dir(path)); statErr != nil || !info.IsDir() { // #nosec G703 -- store path comes from AI_GATEWAY_MODEL_ADAPTERS_FILE
			return nil, fmt.Errorf("model adapter directory is unavailable")
		}
		return adapters, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open model adapter settings: %w", err)
	}
	defer file.Close()
	body, err := io.ReadAll(io.LimitReader(file, maxModelAdapterBytes+1))
	if err != nil || len(body) > maxModelAdapterBytes {
		return nil, errors.New("read model adapter settings failed")
	}
	if err := json.Unmarshal(body, &adapters.models); err != nil || adapters.models == nil || len(adapters.models) > maxModelAdapters {
		return nil, errors.New("invalid model adapter settings")
	}
	seen := make(map[string]bool, len(adapters.models))
	for _, model := range adapters.models {
		if err := model.validate(); err != nil || seen[model.ID] {
			return nil, errors.New("invalid model adapter settings")
		}
		seen[model.ID] = true
	}
	return adapters, nil
}

func (s *ModelAdapters) Providers() []ModelProvider {
	providers := make([]ModelProvider, 0, len(s.providers))
	for id := range s.providers {
		providers = append(providers, ModelProvider{ID: id})
	}
	slices.SortFunc(providers, func(a, b ModelProvider) int { return strings.Compare(a.ID, b.ID) })
	return providers
}

func (s *ModelAdapters) List() []ModelAdapter {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return slices.Clone(s.models)
}

func (s *ModelAdapters) Get(id string) (ModelAdapter, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, model := range s.models {
		if model.ID == id {
			return model, true
		}
	}
	return ModelAdapter{}, false
}

func (s *ModelAdapters) Save(model ModelAdapter) error {
	if err := model.validate(); err != nil {
		return err
	}
	if !s.providers[model.ProviderID] {
		return fmt.Errorf("%w: provider is unavailable", ErrModelAdapter)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := slices.Clone(s.models)
	index := slices.IndexFunc(next, func(existing ModelAdapter) bool { return existing.ID == model.ID })
	if index >= 0 {
		next[index] = model
	} else {
		if len(next) >= maxModelAdapters {
			return fmt.Errorf("%w: model adapter limit reached", ErrModelAdapter)
		}
		next = append(next, model)
		slices.SortFunc(next, func(a, b ModelAdapter) int { return strings.Compare(a.ID, b.ID) })
	}
	body, err := json.Marshal(next)
	if err != nil {
		return err
	}
	if err := saveAdapterSettings(s.path, body); err != nil {
		return err
	}
	s.models = next
	return nil
}

func saveAdapterSettings(path string, body []byte) error {
	temp, err := os.CreateTemp(filepath.Dir(path), ".model-adapters-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	_, writeErr := temp.Write(body)
	if writeErr == nil {
		writeErr = temp.Sync()
	}
	if closeErr := temp.Close(); writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		return writeErr
	}
	return os.Rename(temp.Name(), path)
}
