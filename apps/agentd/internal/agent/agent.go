package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/deos/agentd/internal/config"
	"github.com/deos/agentd/internal/procstat"
)

// Version is reported by /v1/info.
const Version = "0.1.0"

const snapshotFile = "manifest-snapshot.json"

// CacheStats describes the warmed local cache.
type CacheStats struct {
	Entries int   `json:"entries"`
	Bytes   int64 `json:"bytes"`
}

type cache struct {
	mu      sync.RWMutex
	entries map[string]string
	bytes   int64
}

func newCache() *cache {
	return &cache{entries: map[string]string{}}
}

func (c *cache) set(key, value string) {
	if value == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if previous, exists := c.entries[key]; exists {
		c.bytes -= int64(len(key) + len(previous))
	}
	c.entries[key] = value
	c.bytes += int64(len(key) + len(value))
}

func (c *cache) stats() CacheStats {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return CacheStats{Entries: len(c.entries), Bytes: c.bytes}
}

// EmployeeView is the API representation of an employee.
type EmployeeView struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Skills      []string `json:"skills"`
}

// SkillView is the API representation of a skill. Prompts are never exposed.
type SkillView struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Description  string `json:"description,omitempty"`
	PromptDigest string `json:"promptDigest"`
	PromptBytes  int    `json:"promptBytes"`
}

// Manifest is the tenant manifest served to local callers.
type Manifest struct {
	TenantID    string         `json:"tenantId"`
	EmployeeSet string         `json:"employeeSet"`
	Employees   []EmployeeView `json:"employees"`
	Skills      []SkillView    `json:"skills"`
}

// Info is the agentd status payload.
type Info struct {
	TenantID        string     `json:"tenantId"`
	EmployeeSet     string     `json:"employeeSet"`
	Version         string     `json:"version"`
	UptimeSeconds   float64    `json:"uptimeSeconds"`
	Ready           bool       `json:"ready"`
	ReadinessReason string     `json:"readinessReason,omitempty"`
	TokenExpiresAt  time.Time  `json:"tokenExpiresAt"`
	Employees       int        `json:"employees"`
	Skills          int        `json:"skills"`
	Cache           CacheStats `json:"cache"`
	RSSBytes        int64      `json:"rssBytes"`
}

// Agent holds tenant config, the short-lived token and the warmed local cache.
type Agent struct {
	cfg       config.Config
	startedAt time.Time
	cache     *cache
	manifest  Manifest
}

// New builds the cache and persists a token-free snapshot of the manifest.
func New(cfg config.Config) (*Agent, error) {
	instance := &Agent{
		cfg:       cfg,
		startedAt: time.Now().UTC(),
		cache:     newCache(),
	}
	instance.manifest = buildManifest(cfg)
	for _, skill := range cfg.Skills {
		instance.cache.set("skill:"+skill.ID+":prompt", skill.Prompt)
		instance.cache.set("skill:"+skill.ID+":description", skill.Description)
	}
	for _, employee := range cfg.Employees {
		instance.cache.set("employee:"+employee.ID+":description", employee.Description)
	}
	if err := persistSnapshot(cfg, instance.manifest); err != nil {
		return nil, err
	}
	return instance, nil
}

// Ready reports whether the tenant token is still valid.
func (a *Agent) Ready(now time.Time) (bool, string) {
	if now.Before(a.cfg.TenantToken.ExpiresAt) {
		return true, ""
	}
	return false, "tenant_token_expired"
}

// Info returns the current status. The tenant token is never included.
func (a *Agent) Info(now time.Time) Info {
	ready, reason := a.Ready(now)
	return Info{
		TenantID:        a.cfg.TenantID,
		EmployeeSet:     a.cfg.EmployeeSet,
		Version:         Version,
		UptimeSeconds:   now.Sub(a.startedAt).Seconds(),
		Ready:           ready,
		ReadinessReason: reason,
		TokenExpiresAt:  a.cfg.TenantToken.ExpiresAt,
		Employees:       len(a.manifest.Employees),
		Skills:          len(a.manifest.Skills),
		Cache:           a.cache.stats(),
		RSSBytes:        procstat.MaxRSSBytes(),
	}
}

// Manifest returns the cached tenant manifest.
func (a *Agent) Manifest() Manifest {
	return a.manifest
}

func buildManifest(cfg config.Config) Manifest {
	manifest := Manifest{
		TenantID:    cfg.TenantID,
		EmployeeSet: cfg.EmployeeSet,
		Employees:   make([]EmployeeView, 0, len(cfg.Employees)),
		Skills:      make([]SkillView, 0, len(cfg.Skills)),
	}
	for _, employee := range cfg.Employees {
		manifest.Employees = append(manifest.Employees, EmployeeView{
			ID:          employee.ID,
			Name:        employee.Name,
			Description: employee.Description,
			Skills:      append([]string(nil), employee.Skills...),
		})
	}
	for _, skill := range cfg.Skills {
		manifest.Skills = append(manifest.Skills, SkillView{
			ID:           skill.ID,
			Name:         skill.Name,
			Description:  skill.Description,
			PromptDigest: promptDigest(skill.Prompt),
			PromptBytes:  len(skill.Prompt),
		})
	}
	return manifest
}

func promptDigest(prompt string) string {
	sum := sha256.Sum256([]byte(prompt))
	return "sha256:" + hex.EncodeToString(sum[:])[:16]
}

type snapshot struct {
	TenantID    string         `json:"tenantId"`
	EmployeeSet string         `json:"employeeSet"`
	LoadedAt    time.Time      `json:"loadedAt"`
	Employees   []EmployeeView `json:"employees"`
	Skills      []SkillView    `json:"skills"`
}

func persistSnapshot(cfg config.Config, manifest Manifest) error {
	if err := os.MkdirAll(cfg.CacheDir, 0o700); err != nil {
		return fmt.Errorf("create cache dir: %w", err)
	}
	payload := snapshot{
		TenantID:    manifest.TenantID,
		EmployeeSet: manifest.EmployeeSet,
		LoadedAt:    time.Now().UTC(),
		Employees:   manifest.Employees,
		Skills:      manifest.Skills,
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal cache snapshot: %w", err)
	}
	path := filepath.Join(cfg.CacheDir, snapshotFile)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o640); err != nil {
		return fmt.Errorf("write cache snapshot: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("replace cache snapshot: %w", err)
	}
	return nil
}
