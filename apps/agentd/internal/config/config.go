package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const maxConfigBytes = 4 << 20

var idPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{1,63}$`)

// TokenConfig is a short-lived tenant token. The value is normally injected via
// AGENTD_TENANT_TOKEN so it does not have to live on disk.
type TokenConfig struct {
	Value     string    `json:"value,omitempty"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// Employee is one digital employee in the tenant manifest.
type Employee struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Skills      []string `json:"skills"`
}

// Skill is a prompt-backed capability cached by agentd.
type Skill struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Prompt      string `json:"prompt"`
}

// Config is the tenant-side configuration loaded by agentd.
type Config struct {
	TenantID    string      `json:"tenantId"`
	EmployeeSet string      `json:"employeeSet,omitempty"`
	HTTPAddr    string      `json:"httpAddr"`
	CacheDir    string      `json:"cacheDir,omitempty"`
	ReadyFile   string      `json:"readyFile,omitempty"`
	TenantToken TokenConfig `json:"tenantToken"`
	Employees   []Employee  `json:"employees"`
	Skills      []Skill     `json:"skills"`
}

// Load reads a config file, applies AGENTD_* environment overrides and validates
// the result. Token values must never be logged by callers.
func Load(path string) (Config, error) {
	if strings.TrimSpace(path) == "" {
		return Config{}, errors.New("config path is required")
	}
	info, err := os.Stat(path)
	if err != nil {
		return Config{}, fmt.Errorf("stat config: %w", err)
	}
	if info.Size() > maxConfigBytes {
		return Config{}, fmt.Errorf("config file exceeds %d bytes", maxConfigBytes)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("read config: %w", err)
	}
	var cfg Config
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cfg); err != nil {
		return Config{}, fmt.Errorf("parse config: %w", err)
	}
	if err := applyEnv(&cfg); err != nil {
		return Config{}, err
	}
	applyDefaults(&cfg)
	if err := validate(cfg, time.Now()); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func applyEnv(cfg *Config) error {
	if value := strings.TrimSpace(os.Getenv("AGENTD_TENANT_ID")); value != "" {
		cfg.TenantID = value
	}
	if value := strings.TrimSpace(os.Getenv("AGENTD_EMPLOYEE_SET")); value != "" {
		cfg.EmployeeSet = value
	}
	if value := strings.TrimSpace(os.Getenv("AGENTD_HTTP_ADDR")); value != "" {
		cfg.HTTPAddr = value
	}
	if value := strings.TrimSpace(os.Getenv("AGENTD_CACHE_DIR")); value != "" {
		cfg.CacheDir = value
	}
	if value := strings.TrimSpace(os.Getenv("AGENTD_READY_FILE")); value != "" {
		cfg.ReadyFile = value
	}
	if value := os.Getenv("AGENTD_TENANT_TOKEN"); strings.TrimSpace(value) != "" {
		cfg.TenantToken.Value = strings.TrimSpace(value)
	}
	if value := strings.TrimSpace(os.Getenv("AGENTD_TOKEN_EXPIRES_AT")); value != "" {
		expiresAt, err := time.Parse(time.RFC3339, value)
		if err != nil {
			return errors.New("AGENTD_TOKEN_EXPIRES_AT must be RFC3339")
		}
		cfg.TenantToken.ExpiresAt = expiresAt
	}
	return nil
}

func applyDefaults(cfg *Config) {
	if strings.TrimSpace(cfg.EmployeeSet) == "" {
		cfg.EmployeeSet = "default"
	}
	if strings.TrimSpace(cfg.CacheDir) == "" {
		cfg.CacheDir = ".agentd-cache"
	}
	cfg.TenantID = strings.TrimSpace(cfg.TenantID)
	cfg.HTTPAddr = strings.TrimSpace(cfg.HTTPAddr)
	cfg.TenantToken.Value = strings.TrimSpace(cfg.TenantToken.Value)
}

func validate(cfg Config, now time.Time) error {
	if cfg.TenantID == "" {
		return errors.New("tenantId is required")
	}
	if len(cfg.TenantID) > 128 {
		return errors.New("tenantId is too long")
	}
	if len(cfg.EmployeeSet) > 64 {
		return errors.New("employeeSet is too long")
	}
	if err := validateLoopbackAddr(cfg.HTTPAddr); err != nil {
		return err
	}
	if cfg.TenantToken.Value == "" {
		return errors.New("tenantToken.value is required (or set AGENTD_TENANT_TOKEN)")
	}
	if cfg.TenantToken.ExpiresAt.IsZero() {
		return errors.New("tenantToken.expiresAt is required")
	}
	if !cfg.TenantToken.ExpiresAt.After(now) {
		return errors.New("tenantToken.expiresAt must be in the future")
	}
	if len(cfg.Skills) == 0 {
		return errors.New("at least one skill is required")
	}
	if len(cfg.Skills) > 200 {
		return errors.New("too many skills")
	}
	if len(cfg.Employees) == 0 {
		return errors.New("at least one employee is required")
	}
	if len(cfg.Employees) > 100 {
		return errors.New("too many employees")
	}

	skills := make(map[string]struct{}, len(cfg.Skills))
	for _, skill := range cfg.Skills {
		if !idPattern.MatchString(skill.ID) {
			return fmt.Errorf("skill id %q is invalid", skill.ID)
		}
		if _, exists := skills[skill.ID]; exists {
			return fmt.Errorf("duplicate skill id %q", skill.ID)
		}
		skills[skill.ID] = struct{}{}
		if err := validateName("skill", skill.Name); err != nil {
			return err
		}
		if len(skill.Description) > 500 {
			return fmt.Errorf("skill %q description is too long", skill.ID)
		}
		if strings.TrimSpace(skill.Prompt) == "" {
			return fmt.Errorf("skill %q prompt is required", skill.ID)
		}
		if len(skill.Prompt) > 32<<10 {
			return fmt.Errorf("skill %q prompt is too long", skill.ID)
		}
	}

	employees := make(map[string]struct{}, len(cfg.Employees))
	for _, employee := range cfg.Employees {
		if !idPattern.MatchString(employee.ID) {
			return fmt.Errorf("employee id %q is invalid", employee.ID)
		}
		if _, exists := employees[employee.ID]; exists {
			return fmt.Errorf("duplicate employee id %q", employee.ID)
		}
		employees[employee.ID] = struct{}{}
		if err := validateName("employee", employee.Name); err != nil {
			return err
		}
		if len(employee.Description) > 500 {
			return fmt.Errorf("employee %q description is too long", employee.ID)
		}
		if len(employee.Skills) == 0 {
			return fmt.Errorf("employee %q has no skills", employee.ID)
		}
		seen := make(map[string]struct{}, len(employee.Skills))
		for _, skillID := range employee.Skills {
			if _, exists := skills[skillID]; !exists {
				return fmt.Errorf("employee %q references unknown skill %q", employee.ID, skillID)
			}
			if _, duplicate := seen[skillID]; duplicate {
				return fmt.Errorf("employee %q references skill %q twice", employee.ID, skillID)
			}
			seen[skillID] = struct{}{}
		}
	}
	return nil
}

func validateLoopbackAddr(addr string) error {
	if addr == "" {
		return errors.New("httpAddr is required")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return errors.New("httpAddr must be host:port")
	}
	switch host {
	case "127.0.0.1", "localhost", "::1":
	default:
		return errors.New("httpAddr must bind to loopback (127.0.0.1, localhost or ::1)")
	}
	number, err := strconv.Atoi(port)
	if err != nil || number < 0 || number > 65535 {
		return errors.New("httpAddr port is invalid")
	}
	return nil
}

func validateName(kind, name string) error {
	if strings.TrimSpace(name) == "" {
		return fmt.Errorf("%s name is required", kind)
	}
	if len(name) > 80 {
		return fmt.Errorf("%s name is too long", kind)
	}
	return nil
}
