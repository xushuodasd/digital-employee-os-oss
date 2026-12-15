package config

import (
	"crypto/cipher"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	MaxOfficialConfigBytes     = 1 << 20
	DefaultOfficialMaxInFlight = 16
	maxOfficialMaxInFlight     = 10000
	maxOfficialUpstreamModels  = 128
	maxOfficialUpstreamPrices  = 128
	maxOfficialPrice           = 1_000_000_000_000
	maxOfficialContextTokens   = 4_194_304
)

var (
	ErrOfficialConfig            = errors.New("invalid official model configuration")
	ErrOfficialRevision          = errors.New("official model configuration changed")
	ErrOfficialCredential        = errors.New("official model credential not configured")
	ErrOfficialRoute             = errors.New("official model route not found")
	ErrOfficialRotationBlocked   = errors.New("verify a backup route for each affected capability before rotating this credential")
	ErrOfficialIncompletePricing = errors.New("published chat requires a complete pricing schedule")
	currencyCode                 = regexp.MustCompile("^[A-Z]{3}$")
)

type OfficialSnapshot struct {
	Revision int64             `json:"revision"`
	Channels []OfficialChannel `json:"channels"`
	Models   []OfficialModel   `json:"models"`
}

type OfficialChannel struct {
	ID             string                  `json:"id"`
	Name           string                  `json:"name"`
	Protocol       string                  `json:"protocol"`
	Region         string                  `json:"region,omitempty"`
	Workspace      string                  `json:"workspace,omitempty"`
	Endpoints      []OfficialEndpoint      `json:"endpoints"`
	Credentials    []OfficialCredential    `json:"credentials"`
	UpstreamModels []OfficialUpstreamModel `json:"upstreamModels,omitempty"`
}

type OfficialUpstreamModel struct {
	ID            string         `json:"id"`
	EndpointID    string         `json:"endpointId"`
	CredentialID  string         `json:"credentialId"`
	UpstreamModel string         `json:"upstreamModel"`
	MaxInFlight   int            `json:"maxInFlight,omitempty"`
	Prices        []OfficialCost `json:"prices"`
}

type OfficialEndpoint struct {
	ID  string `json:"id"`
	URL string `json:"url"`
}

type OfficialCredential struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	EndpointID string `json:"endpointId"`
	Configured bool   `json:"configured"`
	Disabled   bool   `json:"disabled,omitempty"`
}

type OfficialModel struct {
	ID              string                `json:"id"`
	DisplayName     string                `json:"displayName"`
	Enabled         bool                  `json:"enabled"`
	Default         bool                  `json:"default,omitempty"`
	MaxOutputTokens int                   `json:"maxOutputTokens"`
	ContextTokens   int                   `json:"contextTokens,omitempty"`
	Capabilities    []string              `json:"capabilities"`
	Prices          []OfficialPrice       `json:"prices"`
	Routes          []OfficialRouteConfig `json:"routes"`
}

type OfficialPrice struct {
	Capability   string     `json:"capability"`
	Unit         string     `json:"unit"`
	PointsMicros int64      `json:"pointsMicros"`
	EffectiveAt  *time.Time `json:"effectiveAt,omitempty"`
}

type OfficialRouteConfig struct {
	ID               string         `json:"id"`
	ChannelID        string         `json:"channelId"`
	EndpointID       string         `json:"endpointId"`
	CredentialID     string         `json:"credentialId"`
	UpstreamModel    string         `json:"upstreamModel"`
	UpstreamSourceID string         `json:"upstreamSourceId,omitempty"`
	Capabilities     []string       `json:"capabilities"`
	MaxInFlight      int            `json:"maxInFlight"`
	Prices           []OfficialCost `json:"prices"`
	Disabled         bool           `json:"disabled,omitempty"`
}

type OfficialCost struct {
	Capability string `json:"capability"`
	Unit       string `json:"unit"`
	CostMicros int64  `json:"costMicros"`
	Currency   string `json:"currency"`
	// CNYRateMicros is the number of micro yuan per unit of upstream currency.
	CNYRateMicros int64      `json:"cnyRateMicros,omitempty"`
	EffectiveAt   *time.Time `json:"effectiveAt,omitempty"`
}

// OfficialTarget is an internal snapshot of a callable route and its credential.
type OfficialTarget struct {
	OfficialRouteConfig
	Binding           string
	Version           string
	CredentialVersion string
	Protocol          string
	URL               string
	APIKey            string
	Verified          []string
	// UpstreamCapacitySourceID also applies to an inline route matching a registered source.
	UpstreamCapacitySourceID string
	UpstreamMaxInFlight      int
}

type officialState struct {
	Snapshot OfficialSnapshot             `json:"snapshot"`
	Secrets  map[string]string            `json:"encryptedCredentials"`
	Verified map[string]map[string]string `json:"verified"`
}

type OfficialStore struct {
	mu      sync.RWMutex
	path    string
	cipher  cipherSet
	journal cipher.AEAD
	state   officialState
}

func OpenOfficialStore(path, masterKey string) (*OfficialStore, error) {
	local, err := newLocalCredentialCipher(masterKey)
	if err != nil {
		return nil, err
	}
	return openOfficialStore(path, cipherSet{local: local})
}

// OpenOfficialStoreWithVault protects new credentials with Vault Transit. A
// non-empty master key keeps legacy local ciphertext readable.
func OpenOfficialStoreWithVault(path, masterKey string, vault *VaultConfig) (*OfficialStore, error) {
	var set cipherSet
	if masterKey != "" {
		local, err := newLocalCredentialCipher(masterKey)
		if err != nil {
			return nil, err
		}
		set.local = local
	}
	if vault != nil {
		managed, err := newVaultCredentialCipher(*vault)
		if err != nil {
			return nil, err
		}
		set.vault = managed
	}
	if set.local == nil && set.vault == nil {
		return nil, errors.New("official model storage needs a master key or Vault Transit")
	}
	return openOfficialStore(path, set)
}

func openOfficialStore(path string, creds cipherSet) (*OfficialStore, error) {
	state := officialState{
		Snapshot: OfficialSnapshot{Channels: []OfficialChannel{}, Models: []OfficialModel{}},
		Secrets:  make(map[string]string), Verified: make(map[string]map[string]string),
	}
	file, err := os.Open(path) // #nosec G703 -- store path comes from AI_GATEWAY_OFFICIAL_MODELS_FILE
	switch {
	case errors.Is(err, os.ErrNotExist):
		info, statErr := os.Stat(filepath.Dir(path)) // #nosec G703 -- store path comes from AI_GATEWAY_OFFICIAL_MODELS_FILE
		if statErr != nil || !info.IsDir() {
			return nil, errors.New("official model storage directory is unavailable")
		}
	case err != nil:
		return nil, errors.New("official model storage is unavailable")
	default:
		defer file.Close()
		raw, readErr := io.ReadAll(io.LimitReader(file, 4*MaxOfficialConfigBytes+1))
		if readErr != nil || len(raw) > 4*MaxOfficialConfigBytes || json.Unmarshal(raw, &state) != nil {
			return nil, errors.New("could not load official model storage")
		}
		if err := validateOfficial(&state.Snapshot); err != nil {
			return nil, err
		}
	}
	journal, err := creds.journal(path)
	if err != nil {
		return nil, err
	}
	store := &OfficialStore{path: path, cipher: creds, journal: journal, state: state}
	for id, secret := range state.Secrets {
		_, binding, found := credentialBinding(state.Snapshot, id)
		if !found {
			return nil, errors.New("official credential has no matching endpoint")
		}
		if _, err := store.unseal(binding, secret); err != nil {
			return nil, errors.New("could not decrypt official credentials")
		}
	}
	return store, nil
}

func (s *OfficialStore) Save(next OfficialSnapshot) (OfficialSnapshot, error) {
	if err := validateOfficial(&next); err != nil {
		return OfficialSnapshot{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.state
	if next.Revision != current.Snapshot.Revision {
		return OfficialSnapshot{}, ErrOfficialRevision
	}
	next.Revision++
	updated := officialState{Snapshot: next, Secrets: make(map[string]string), Verified: make(map[string]map[string]string)}
	for id, secret := range current.Secrets {
		_, oldBinding, _ := credentialBinding(current.Snapshot, id)
		_, binding, exists := credentialBinding(next, id)
		if exists && binding == oldBinding {
			updated.Secrets[id] = secret
		}
	}
	now := time.Now()
	for _, model := range updated.Snapshot.Models {
		for _, route := range model.Routes {
			target, err := s.target(updated, route)
			if err != nil {
				continue
			}
			for capability, version := range current.Verified[route.ID] {
				if version == target.Version && slices.Contains(route.Capabilities, capability) {
					if updated.Verified[route.ID] == nil {
						updated.Verified[route.ID] = make(map[string]string)
					}
					updated.Verified[route.ID][capability] = version
				}
			}
		}
		if !model.Enabled {
			continue
		}
		if slices.Contains(model.Capabilities, "chat") && !model.chatPriceSchedule().continuousFrom(now) &&
			!model.preservesLegacyChatPrices(current.Snapshot.Models) {
			return OfficialSnapshot{}, ErrOfficialIncompletePricing
		}
		for _, capability := range model.Capabilities {
			verified := slices.ContainsFunc(model.Routes, func(route OfficialRouteConfig) bool {
				return !route.Disabled && updated.Verified[route.ID][capability] != ""
			})
			if !verified {
				return OfficialSnapshot{}, invalidOfficial("enabled models need a tested route for each capability")
			}
		}
	}
	if err := s.persist(updated); err != nil {
		return OfficialSnapshot{}, err
	}
	return s.snapshotLocked(), nil
}

func (s *OfficialStore) Snapshot() OfficialSnapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.snapshotLocked()
}

func (s *OfficialStore) snapshotLocked() OfficialSnapshot {
	raw, _ := json.Marshal(s.state.Snapshot)
	var snapshot OfficialSnapshot
	_ = json.Unmarshal(raw, &snapshot)
	for c := range snapshot.Channels {
		if snapshot.Channels[c].Endpoints == nil {
			snapshot.Channels[c].Endpoints = []OfficialEndpoint{}
		}
		if snapshot.Channels[c].Credentials == nil {
			snapshot.Channels[c].Credentials = []OfficialCredential{}
		}
		for k := range snapshot.Channels[c].Credentials {
			cred := &snapshot.Channels[c].Credentials[k]
			cred.Configured = s.state.Secrets[cred.ID] != ""
		}
	}
	for index := range snapshot.Models {
		model := &snapshot.Models[index]
		if model.Routes == nil {
			model.Routes = []OfficialRouteConfig{}
		}
		if model.Prices == nil {
			model.Prices = []OfficialPrice{}
		}
		for routeIndex := range model.Routes {
			if model.Routes[routeIndex].Prices == nil {
				model.Routes[routeIndex].Prices = []OfficialCost{}
			}
		}
	}
	return snapshot
}

func (s *OfficialStore) SetCredential(id, key string, revision int64) error {
	if len(key) == 0 || len(key) > 4096 || strings.IndexFunc(key, unicode.IsSpace) != -1 ||
		strings.IndexFunc(key, unicode.IsControl) != -1 {
		return invalidOfficial("invalid credential value")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if revision != s.state.Snapshot.Revision {
		return ErrOfficialRevision
	}
	location, ok := locateCredential(s.state.Snapshot, id)
	if !ok {
		return ErrOfficialCredential
	}
	binding := location.binding
	if existing := s.state.Secrets[id]; existing != "" {
		previous, err := s.unseal(binding, existing)
		if err != nil {
			return ErrOfficialCredential
		}
		if subtle.ConstantTimeCompare([]byte(previous), []byte(key)) == 1 {
			return nil
		}
		if s.rotationDropsCapability(id, previous) {
			return ErrOfficialRotationBlocked
		}
	}
	encrypted, err := s.cipher.Seal(binding, key)
	if err != nil {
		return err
	}
	next := s.state
	next.Secrets = make(map[string]string, len(s.state.Secrets)+1)
	for id, value := range s.state.Secrets {
		next.Secrets[id] = value
	}
	next.Secrets[id] = encrypted
	next.Snapshot.Revision++
	return s.persist(next)
}

func (s *OfficialStore) rotationDropsCapability(credentialID, previousKey string) bool {
	for _, model := range s.state.Snapshot.Models {
		if !model.Enabled {
			continue
		}
		current := make(map[string]bool)
		backup := make(map[string]bool)
		for _, target := range s.targets(model) {
			capabilities := backup
			// Identical keys share a revocation risk across channel records.
			if target.CredentialID == credentialID || subtle.ConstantTimeCompare([]byte(target.APIKey), []byte(previousKey)) == 1 {
				capabilities = current
			}
			for _, capability := range target.Verified {
				capabilities[capability] = true
			}
		}
		for capability := range current {
			if !backup[capability] {
				return true
			}
		}
	}
	return false
}

func (s *OfficialStore) VerifyRoute(id, capability, version string) error {
	return s.VerifyModelRoute("", id, capability, version)
}

// VerifyModelRoute can bind a verification to the model owning the tested route.
func (s *OfficialStore) VerifyModelRoute(modelID, id, capability, version string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	model, target, err := s.routeLocked(s.state, id)
	if err != nil {
		return err
	}
	if (modelID != "" && model.ID != modelID) || version != target.Version || !slices.Contains(target.Capabilities, capability) {
		return ErrOfficialRevision
	}
	next := s.state
	next.Verified = make(map[string]map[string]string, len(s.state.Verified)+1)
	for routeID, capabilities := range s.state.Verified {
		next.Verified[routeID] = capabilities
	}
	next.Verified[id] = make(map[string]string, len(s.state.Verified[id])+1)
	for key, existing := range s.state.Verified[id] {
		next.Verified[id][key] = existing
	}
	next.Verified[id][capability] = version
	return s.persist(next)
}

func (s *OfficialStore) Route(id string) (OfficialModel, OfficialTarget, error) {
	return s.RouteAtRevision(id, nil)
}

// RouteAtRevision resolves the target and optional precondition in the same snapshot.
func (s *OfficialStore) RouteAtRevision(id string, expectedRevision *int64) (OfficialModel, OfficialTarget, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if expectedRevision != nil && *expectedRevision != s.state.Snapshot.Revision {
		return OfficialModel{}, OfficialTarget{}, ErrOfficialRevision
	}
	return s.routeLocked(s.state, id)
}

func (s *OfficialStore) routeLocked(state officialState, id string) (OfficialModel, OfficialTarget, error) {
	for _, model := range state.Snapshot.Models {
		for _, route := range model.Routes {
			if route.ID == id {
				target, err := s.target(state, route)
				return model, target, err
			}
		}
	}
	return OfficialModel{}, OfficialTarget{}, ErrOfficialRoute
}

func (s *OfficialStore) Model(id string) (OfficialModel, []OfficialTarget, int64, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, model := range s.state.Snapshot.Models {
		if model.ID != id {
			continue
		}
		return model, s.targets(model), s.state.Snapshot.Revision, true
	}
	return OfficialModel{}, nil, s.state.Snapshot.Revision, false
}

type OfficialCatalogEntry struct {
	OfficialModel
	VerifiedCapabilities map[string]bool
}

// Catalog resolves model and route configuration together from one revision.
func (s *OfficialStore) Catalog() []OfficialCatalogEntry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	models := s.snapshotLocked().Models
	entries := make([]OfficialCatalogEntry, 0, len(models))
	for _, model := range models {
		verified := make(map[string]bool)
		for _, target := range s.targets(model) {
			for _, capability := range target.Verified {
				verified[capability] = true
			}
		}
		entries = append(entries, OfficialCatalogEntry{OfficialModel: model, VerifiedCapabilities: verified})
	}
	return entries
}

func (s *OfficialStore) targets(model OfficialModel) []OfficialTarget {
	if !model.Enabled {
		return nil
	}
	targets := make([]OfficialTarget, 0, len(model.Routes))
	for _, route := range model.Routes {
		if route.Disabled {
			continue
		}
		target, err := s.target(s.state, route)
		if err == nil && len(target.Verified) > 0 {
			targets = append(targets, target)
		}
	}
	return targets
}

func (s *OfficialStore) target(state officialState, route OfficialRouteConfig) (OfficialTarget, error) {
	credential, binding, ok := credentialBinding(state.Snapshot, route.CredentialID)
	if !ok || credential.Disabled || state.Secrets[route.CredentialID] == "" {
		return OfficialTarget{}, ErrOfficialCredential
	}
	secret := state.Secrets[route.CredentialID]
	key, err := s.unseal(binding, secret)
	if err != nil {
		return OfficialTarget{}, ErrOfficialCredential
	}
	for _, channel := range state.Snapshot.Channels {
		if channel.ID != route.ChannelID {
			continue
		}
		capacitySourceID := ""
		upstreamMaxInFlight := 0
		index := slices.IndexFunc(channel.UpstreamModels, func(source OfficialUpstreamModel) bool {
			if route.UpstreamSourceID != "" {
				return source.ID == route.UpstreamSourceID
			}
			return source.EndpointID == route.EndpointID && source.CredentialID == route.CredentialID &&
				source.UpstreamModel == route.UpstreamModel
		})
		if route.UpstreamSourceID != "" && index < 0 {
			return OfficialTarget{}, ErrOfficialRoute
		}
		if index >= 0 {
			source := channel.UpstreamModels[index]
			capacitySourceID = source.ID
			upstreamMaxInFlight = source.MaxInFlight
			if route.UpstreamSourceID != "" {
				route.Prices = source.Prices
			}
		}
		for _, endpoint := range channel.Endpoints {
			if endpoint.ID != route.EndpointID {
				continue
			}
			credentialHash := sha256.Sum256([]byte(binding + "\x00" + secret))
			hash := sha256.Sum256([]byte(hex.EncodeToString(credentialHash[:]) + "\x00" + route.UpstreamModel))
			version := hex.EncodeToString(hash[:])
			target := OfficialTarget{
				OfficialRouteConfig:      route,
				Binding:                  binding,
				Version:                  version,
				CredentialVersion:        hex.EncodeToString(credentialHash[:]),
				Protocol:                 channel.Protocol,
				URL:                      endpoint.URL,
				APIKey:                   key,
				UpstreamCapacitySourceID: capacitySourceID,
				UpstreamMaxInFlight:      upstreamMaxInFlight,
			}
			for _, capability := range route.Capabilities {
				if state.Verified[route.ID][capability] == version {
					target.Verified = append(target.Verified, capability)
				}
			}
			return target, nil
		}
	}
	return OfficialTarget{}, ErrOfficialRoute
}

func (s *OfficialStore) unseal(binding, encrypted string) (string, error) {
	return s.cipher.Open(binding, encrypted)
}

func (s *OfficialStore) persist(state officialState) error {
	raw, err := json.Marshal(state)
	if err != nil || len(raw) > 4*MaxOfficialConfigBytes {
		return errors.New("official model storage limit exceeded")
	}
	file, err := os.CreateTemp(filepath.Dir(s.path), ".official-models-*")
	if err != nil {
		return errors.New("official model storage is unavailable")
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(raw)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil || os.Rename(file.Name(), s.path) != nil {
		return errors.New("could not persist official model storage")
	}
	s.state = state
	return nil
}

// OfficialProvider is the credential and origin bound for one provider request.
type OfficialProvider struct {
	Protocol string
	URL      string
	APIKey   string `json:"-"`
}

type credentialLocation struct {
	credential OfficialCredential
	protocol   string
	url        string
	binding    string
}

func locateCredential(snapshot OfficialSnapshot, id string) (credentialLocation, bool) {
	for _, channel := range snapshot.Channels {
		for _, cred := range channel.Credentials {
			if cred.ID != id {
				continue
			}
			for _, endpoint := range channel.Endpoints {
				if endpoint.ID == cred.EndpointID {
					binding := strings.Join([]string{channel.ID, channel.Protocol, channel.Region, channel.Workspace, endpoint.ID, endpoint.URL, id}, "\x00")
					return credentialLocation{
						credential: cred, protocol: channel.Protocol, url: endpoint.URL, binding: binding,
					}, true
				}
			}
		}
	}
	return credentialLocation{}, false
}

func credentialBinding(snapshot OfficialSnapshot, id string) (OfficialCredential, string, bool) {
	location, ok := locateCredential(snapshot, id)
	return location.credential, location.binding, ok
}

// CredentialProvider also works while the operator is setting up the first model.
func (s *OfficialStore) CredentialProvider(id string) (OfficialProvider, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	location, ok := locateCredential(s.state.Snapshot, id)
	ciphertext := s.state.Secrets[id]
	if !ok || location.credential.Disabled || ciphertext == "" {
		return OfficialProvider{}, ErrOfficialCredential
	}
	key, err := s.unseal(location.binding, ciphertext)
	if err != nil {
		return OfficialProvider{}, ErrOfficialCredential
	}
	return OfficialProvider{Protocol: location.protocol, URL: location.url, APIKey: key}, nil
}

func validateOfficial(snapshot *OfficialSnapshot) error {
	if snapshot.Revision < 0 || len(snapshot.Channels) > 64 || len(snapshot.Models) > 128 {
		return invalidOfficial("too many channels or models")
	}
	if snapshot.Channels == nil {
		snapshot.Channels = []OfficialChannel{}
	}
	if snapshot.Models == nil {
		snapshot.Models = []OfficialModel{}
	}
	channels := make(map[string]bool)
	credentials := make(map[string]string)
	upstreamSources := make(map[[2]string]OfficialUpstreamModel)
	for channelIndex := range snapshot.Channels {
		channel := &snapshot.Channels[channelIndex]
		if !modelIDPattern.MatchString(channel.ID) || channels[channel.ID] || !officialLabel(channel.Name) ||
			!slices.Contains([]string{"deepseek", "glm", "openai", "qwen", "openai_compatible", "minimax"}, channel.Protocol) ||
			(channel.Region != "" && !modelIDPattern.MatchString(channel.Region)) ||
			(channel.Workspace != "" && !modelIDPattern.MatchString(channel.Workspace)) ||
			len(channel.Endpoints) > 32 || len(channel.Credentials) > 64 {
			return invalidOfficial("invalid or duplicate channel")
		}
		channels[channel.ID] = true
		endpoints := make(map[string]bool)
		for index := range channel.Endpoints {
			endpoint := &channel.Endpoints[index]
			parsed, err := url.Parse(endpoint.URL)
			if err != nil || parsed.Scheme != "https" || !validOfficialOrigin(parsed) ||
				!modelIDPattern.MatchString(endpoint.ID) || endpoints[endpoint.ID] || len(endpoint.URL) > 400 {
				return invalidOfficial("endpoints must use an explicit HTTPS origin and a unique identifier")
			}
			endpoint.URL = strings.TrimRight(endpoint.URL, "/")
			endpoints[endpoint.ID] = true
		}
		for index := range channel.Credentials {
			cred := &channel.Credentials[index]
			if !modelIDPattern.MatchString(cred.ID) || credentials[cred.ID] != "" || !officialLabel(cred.Label) || !endpoints[cred.EndpointID] {
				return invalidOfficial("credentials require unique IDs, labels, and existing endpoints")
			}
			credentials[cred.ID] = channel.ID + "\x00" + cred.EndpointID
			cred.Configured = false
		}
		if len(channel.UpstreamModels) > maxOfficialUpstreamModels {
			return invalidOfficial("too many upstream models on a channel")
		}
		sourceBindings := make(map[[2]string]bool)
		for index := range channel.UpstreamModels {
			source := &channel.UpstreamModels[index]
			id := [2]string{channel.ID, source.ID}
			binding := [2]string{source.CredentialID, source.UpstreamModel}
			if !modelIDPattern.MatchString(source.ID) || upstreamSources[id].ID != "" ||
				credentials[source.CredentialID] != channel.ID+"\x00"+source.EndpointID ||
				!upstreamIDPattern.MatchString(source.UpstreamModel) || sourceBindings[binding] ||
				source.MaxInFlight < 0 || source.MaxInFlight > maxOfficialMaxInFlight {
				return invalidOfficial("invalid or duplicate upstream model source")
			}
			if source.MaxInFlight == 0 {
				source.MaxInFlight = DefaultOfficialMaxInFlight
			}
			if len(source.Prices) > maxOfficialUpstreamPrices {
				return invalidOfficial("too many upstream prices on a source")
			}
			if err := validateOfficialCosts(source.Prices, nil); err != nil {
				return err
			}
			if source.Prices == nil {
				source.Prices = []OfficialCost{}
			}
			upstreamSources[id] = *source
			sourceBindings[binding] = true
		}
	}
	models := make(map[string]bool)
	routes := make(map[string]bool)
	defaultFound := false
	for _, model := range snapshot.Models {
		if !modelIDPattern.MatchString(model.ID) || models[model.ID] || !officialLabel(model.DisplayName) ||
			model.MaxOutputTokens < 0 || model.MaxOutputTokens > 1<<20 || len(model.Routes) > 32 ||
			!isOfficialCapabilities(model.Capabilities, true) ||
			(model.Default && (defaultFound || !model.Enabled || !slices.Contains(model.Capabilities, "chat"))) {
			return invalidOfficial("invalid or duplicate model")
		}
		if model.ContextTokens < 0 || model.ContextTokens > maxOfficialContextTokens {
			return invalidOfficial("contextTokens must be between 1 and 4194304 when specified")
		}
		models[model.ID] = true
		defaultFound = defaultFound || model.Default
		prices := make(map[string]bool)
		for _, price := range model.Prices {
			start := ""
			if price.EffectiveAt != nil {
				start = price.EffectiveAt.UTC().Format(time.RFC3339Nano)
			}
			key := price.Capability + "\x00" + price.Unit + "\x00" + start
			if !slices.Contains(model.Capabilities, price.Capability) || !officialUnitMatches(price.Capability, price.Unit) ||
				price.PointsMicros < 0 || price.PointsMicros > maxOfficialPrice || prices[key] {
				return invalidOfficial("invalid or duplicate customer price")
			}
			prices[key] = true
		}
		for _, route := range model.Routes {
			if !modelIDPattern.MatchString(route.ID) || routes[route.ID] ||
				credentials[route.CredentialID] != route.ChannelID+"\x00"+route.EndpointID ||
				!upstreamIDPattern.MatchString(route.UpstreamModel) || route.MaxInFlight < 0 || route.MaxInFlight > maxOfficialMaxInFlight ||
				!isOfficialCapabilities(route.Capabilities, true) {
				return invalidOfficial("invalid or duplicate model route")
			}
			routes[route.ID] = true
			if route.UpstreamSourceID != "" {
				source, exists := upstreamSources[[2]string{route.ChannelID, route.UpstreamSourceID}]
				if !exists || source.EndpointID != route.EndpointID ||
					source.CredentialID != route.CredentialID || source.UpstreamModel != route.UpstreamModel {
					return invalidOfficial("route must match an existing upstream model source")
				}
			}
			for _, capability := range route.Capabilities {
				if !slices.Contains(model.Capabilities, capability) {
					return invalidOfficial("route capability must also be offered by its official model")
				}
			}
			if err := validateOfficialCosts(route.Prices, route.Capabilities); err != nil {
				return err
			}
		}
	}
	return nil
}

func validateOfficialCosts(prices []OfficialCost, capabilities []string) error {
	costs := make(map[string]bool)
	currencies := make(map[string]string)
	for _, cost := range prices {
		start := ""
		if cost.EffectiveAt != nil {
			start = cost.EffectiveAt.UTC().Format(time.RFC3339Nano)
		}
		key := cost.Capability + "\x00" + cost.Unit + "\x00" + start
		if !isOfficialCapability(cost.Capability) || (capabilities != nil && !slices.Contains(capabilities, cost.Capability)) ||
			!officialUnitMatches(cost.Capability, cost.Unit) || !currencyCode.MatchString(cost.Currency) ||
			cost.CostMicros < 0 || cost.CostMicros > maxOfficialPrice ||
			cost.CNYRateMicros < 0 || cost.CNYRateMicros > 1_000_000_000 || costs[key] ||
			(currencies[cost.Capability] != "" && currencies[cost.Capability] != cost.Currency) {
			return invalidOfficial("invalid or duplicate upstream price")
		}
		costs[key] = true
		currencies[cost.Capability] = cost.Currency
	}
	return nil
}

func validOfficialOrigin(parsed *url.URL) bool {
	return parsed.Hostname() != "" && parsed.User == nil && parsed.RawQuery == "" &&
		!parsed.ForceQuery && parsed.Fragment == "" && parsed.Opaque == "" &&
		!strings.Contains(parsed.Path, "\\") && !strings.Contains(parsed.Path, "..") && parsed.RawPath == ""
}

func officialLabel(value string) bool {
	return value != "" && len(value) <= 128 && strings.TrimSpace(value) == value && strings.IndexFunc(value, unicode.IsControl) == -1
}

func isOfficialCapabilities(values []string, required bool) bool {
	if required && len(values) == 0 {
		return false
	}
	seen := make(map[string]bool)
	for _, value := range values {
		if !isOfficialCapability(value) || seen[value] {
			return false
		}
		seen[value] = true
	}
	return true
}

func isOfficialCapability(value string) bool {
	switch value {
	case "chat", "reasoning", "tools", "web_search", "file_parse", "image_understanding",
		"video_understanding", "transcription", "image_generation", "speech", "video_generation":
		return true
	default:
		return false
	}
}

func officialUnitMatches(capability, unit string) bool {
	if unit == "call" {
		return true
	}
	token := unit == "input_tokens_1k" || unit == "output_tokens_1k"
	switch capability {
	case "chat", "reasoning", "tools", "web_search", "video_understanding":
		return token
	case "image_understanding":
		return token || unit == "image"
	case "file_parse":
		return token || unit == "page"
	case "image_generation":
		return unit == "image"
	case "video_generation":
		return unit == "video_768p_second" || unit == "video_2k_second"
	case "transcription":
		return unit == "minute"
	case "speech":
		return unit == "characters_1k"
	default:
		return false
	}
}

func invalidOfficial(message string) error { return fmt.Errorf("%w: %s", ErrOfficialConfig, message) }

// ValidUpstreamModelID reports whether the identifier can be saved on an official route.
func ValidUpstreamModelID(id string) bool { return upstreamIDPattern.MatchString(id) }
