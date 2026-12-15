package tools

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Scope is the trusted, immutable snapshot of one planned run. The control
// plane builds it from the frozen plan, lease, and workspace mapping; runners
// must never supply or extend it. VolumeID is the resolved workspace volume for
// this run and is never accepted from the runner.
type Scope struct {
	RunID       string
	OrgID       string
	OwnerID     string
	WorkspaceID string
	VolumeID    string
	Skill       string
	Topic       string
	SourcePath  string
	Recipient   string
}

// Skills understood by the V0 broker. A skill only grants the tools listed in
// skillTools; the platform, not a skill document, remains the authority.
const (
	SkillDailyBrief = "daily-brief"
	SkillCSVSummary = "csv-summary"
)

const (
	ToolSourcesRead    = "sources.read"
	ToolFilesRead      = "files.read"
	ToolModelSummarize = "model.summarize"
	ToolFilesWrite     = "files.write"
	ToolMailSend       = "mail.send"
)

// runIDPattern matches the daily brief run identifier convention. Run IDs are
// used in deterministic artifact paths, so they stay deliberately narrow.
var runIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

var skillTools = map[string][]string{
	SkillDailyBrief: {
		ToolSourcesRead,
		ToolModelSummarize,
		ToolFilesWrite,
		ToolMailSend,
	},
	SkillCSVSummary: {
		ToolFilesRead,
		ToolModelSummarize,
		ToolFilesWrite,
		ToolMailSend,
	},
}

// ToolsForSkill returns the ordered allowlist for a skill. A copy is returned so
// callers cannot widen the policy.
func ToolsForSkill(skill string) []string {
	tools, ok := skillTools[skill]
	if !ok {
		return nil
	}
	return append([]string(nil), tools...)
}

// Allowed reports whether the tool is in the skill's allowlist.
func Allowed(skill, tool string) bool {
	for _, candidate := range skillTools[skill] {
		if candidate == tool {
			return true
		}
	}
	return false
}

// Validate checks the fields every tool call relies on. Skill-specific fields
// (SourcePath, Recipient, Topic) are validated by their adapters.
func (s Scope) Validate() error {
	if !runIDPattern.MatchString(s.RunID) {
		return fmt.Errorf("%w: run ID", ErrInvalidScope)
	}
	for name, value := range map[string]string{
		"org ID": s.OrgID, "owner ID": s.OwnerID,
		"workspace ID": s.WorkspaceID, "volume ID": s.VolumeID,
	} {
		if err := validateToken(name, value); err != nil {
			return err
		}
	}
	if _, ok := skillTools[s.Skill]; !ok {
		return fmt.Errorf("%w: unknown skill", ErrInvalidScope)
	}
	// csv-summary may run without a topic for deterministic reporting; its
	// model.summarize arguments still carry and validate a topic. Every other
	// skill (and any non-empty csv-summary topic) keeps the normal bounds.
	if s.Skill == SkillCSVSummary && strings.TrimSpace(s.Topic) == "" {
		return nil
	}
	if err := validateTopic(s.Topic); err != nil {
		return err
	}
	return nil
}

// validateToken bounds identifiers without imposing a database-specific shape.
func validateToken(name, value string) error {
	if value == "" || len(value) > 256 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return fmt.Errorf("%w: %s", ErrInvalidScope, name)
	}
	return nil
}

func validateTopic(topic string) error {
	topic = strings.TrimSpace(topic)
	if topic == "" || utf8.RuneCountInString(topic) > 120 ||
		strings.IndexFunc(topic, unicode.IsControl) >= 0 {
		return fmt.Errorf("%w: topic", ErrInvalidScope)
	}
	return nil
}
