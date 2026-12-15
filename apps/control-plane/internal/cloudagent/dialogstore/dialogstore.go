// Package dialogstore persists conversational 七曜巡星 turns.
//
// It owns three surfaces:
//
//	New(appPool).ListConversations / CreateConversation / AppendMessage / GetConversation
//	New(appPool).EnqueuePersonalAppTurn / AppendPersonalAppTurn
//	New(ownerPool).Claim / ClaimPersonalApp / Renew / CheckLease / History / RecordTool / Finish
//
// API methods always open a tenant transaction so PostgreSQL RLS applies and
// re-check that the workspace is the signed-in user's personal workspace.
// Worker methods run on the table-owner connection and therefore repeat every
// tenant, owner, workspace and lease predicate explicitly. A single conversation
// has at most one active turn; a turn is idempotent by Idempotency-Key and is
// never retried automatically after an expired lease, because a conversational
// turn may already have produced an external effect.
//
// Every run carries a purpose. Ordinary 巡星 conversations are 'conversation'
// and are claimed only by Claim, so a personal-app build can never be executed
// as an ordinary chat turn. Personal-app builds are 'personal_app_build', bind
// an app id, a workspace-relative project id and the expected app version, and
// are claimed only through ClaimPersonalApp. Until a purpose-aware executor is
// wired, those runs stay queued instead of being picked up by the dialog worker.
package dialogstore

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	StatusQueued    = "queued"
	StatusRunning   = "running"
	StatusSucceeded = "succeeded"
	StatusFailed    = "failed"
	StatusCanceled  = "canceled"

	RoleUser      = "user"
	RoleAssistant = "assistant"
	RoleTool      = "tool"
)

// Purpose is the durable execution intent of a run. It is stored with the run
// and transferred to the claimed Job so the executor never has to infer intent
// from user text, model output, or conversation contents.
const (
	PurposeConversation     = "conversation"
	PurposePersonalAppBuild = "personal_app_build"
)

// ConversationStatus selects the archived-state view of a conversation list.
type ConversationStatus string

const (
	ConversationStatusActive   ConversationStatus = "active"
	ConversationStatusArchived ConversationStatus = "archived"
)

// ConversationKind distinguishes ordinary 巡星 conversations from personal-app
// build conversations. Only the former may bind a user-selected directory.
const (
	ConversationKindConversation     = "conversation"
	ConversationKindPersonalAppBuild = "personal_app_build"
)

const (
	DefaultConversationListLimit = 30
	MaxConversationListLimit     = 100
	// MaxActiveRuns bounds how many turns a workspace may queue before the API
	// asks the caller to wait. One conversation can still have only one.
	MaxActiveRuns = 20
	// DefaultLeaseTTL applies when a worker passes a non-positive lease.
	DefaultLeaseTTL = 3 * time.Minute

	MaxMessageRunes     = 8000
	MaxTitleRunes       = 120
	MaxToolNameRunes    = 128
	MaxToolContentRunes = 16000
	MaxReplyRunes       = 32000
	MaxErrorRunes       = 2000
	MaxArtifactPathLen  = 1024
	MaxClientKeyRunes   = 128
	// MaxProjectIDLen bounds the workspace-relative personal-app project
	// directory. The project id is never a host path.
	MaxProjectIDLen = 200
	// MaxHistoryMessages bounds the transcript handed to the worker so a long
	// conversation cannot grow model context without limit.
	MaxHistoryMessages = 200
	// MaxDirectoryBytes bounds the workspace-relative conversation directory.
	// The migration enforces the same limit.
	MaxDirectoryBytes = 1024
)

// personalAppProjectRoot is the fixed workspace-relative root for generated
// personal-app projects. The project id is derived from the platform-generated
// app id, so it cannot collide with an operator-selected directory.
const personalAppProjectRoot = "personal-apps"

// Sentinels are mapped to HTTP responses by the API layer.
var (
	ErrValidation           = errors.New("invalid dialog input")
	ErrWorkspaceForbidden   = errors.New("workspace is not an owned personal workspace")
	ErrConversationNotFound = errors.New("agent conversation not found")
	ErrTurnActive           = errors.New("an agent conversation turn is already active")
	// ErrConversationArchived rejects a new turn on an archived conversation.
	// Archiving is never lifted implicitly by an append.
	ErrConversationArchived = errors.New("agent conversation is archived")
	ErrIdempotencyConflict  = errors.New("Idempotency-Key reused with a different message")
	ErrQueueFull            = errors.New("agent conversation queue is full")
	ErrLeaseLost            = errors.New("agent conversation lease is no longer active")
	// ErrPersonalAppNotFound collapses a missing app binding and an ordinary
	// conversation into one response so a caller cannot probe app ownership by
	// trying to append a personal-app turn to another conversation.
	ErrPersonalAppNotFound = errors.New("personal app is not available in this workspace")
	// ErrPersonalAppBindingMismatch rejects an app/project that differs from the
	// binding already recorded for the conversation or workspace.
	ErrPersonalAppBindingMismatch  = errors.New("personal app binding does not match")
	ErrPersonalAppBuildUnavailable = errors.New("personal app builds are disabled")
)

// ConversationSummary is the recent-conversation list projection.
type ConversationSummary struct {
	ID         string     `json:"id"`
	Title      string     `json:"title"`
	Directory  string     `json:"directory,omitempty"`
	Kind       string     `json:"kind"`
	ArchivedAt *time.Time `json:"archivedAt,omitempty"`
	UpdatedAt  time.Time  `json:"updatedAt"`
}

// Turn is the accepted (or replayed) user turn.
type Turn struct {
	ConversationID string `json:"conversationId"`
	RunID          string `json:"runId"`
}

// PersonalAppTurnMode is the explicit create-or-update intent of a personal-app
// turn. It is chosen by the trusted API caller and never inferred from message
// text or model output.
type PersonalAppTurnMode string

const (
	// PersonalAppCreate starts a new app. The platform generates the app id and
	// the workspace-relative project id; the caller must not supply either.
	PersonalAppCreate PersonalAppTurnMode = "create"
	// PersonalAppUpdate builds a new version of an app already bound to this
	// org, workspace and owner. The caller supplies the exact app/project and
	// the version it expects the build to start from.
	PersonalAppUpdate PersonalAppTurnMode = "update"
)

// PersonalAppTurnInput is the authorized request to enqueue a personal-app
// build. Message is the user's instruction; the remaining fields are the
// durable app binding.
type PersonalAppTurnInput struct {
	Mode            PersonalAppTurnMode
	AppID           string
	ProjectID       string
	ExpectedVersion int
	Message         string
	Images          []ProgramImage
}

// PersonalAppTurn is the accepted (or replayed) personal-app turn. Create mode
// returns the platform-generated AppID and ProjectID, which the caller must
// persist in the app record before the build result is shown to the user.
type PersonalAppTurn struct {
	ConversationID  string `json:"conversationId"`
	RunID           string `json:"runId"`
	AppID           string `json:"appId"`
	ProjectID       string `json:"projectId"`
	ExpectedVersion int    `json:"expectedVersion"`
}

// Message is one stable transcript entry.
type Message struct {
	ID           string         `json:"id"`
	Role         string         `json:"role"`
	Content      string         `json:"content"`
	Tool         string         `json:"tool,omitempty"`
	RunID        string         `json:"runId,omitempty"`
	ArtifactPath string         `json:"artifactPath,omitempty"`
	Images       []ProgramImage `json:"images,omitempty"`
	CreatedAt    time.Time      `json:"createdAt"`
}

// LatestRun is the most recent turn status exposed with a conversation.
type LatestRun struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

// Conversation is the full transcript view.
type Conversation struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Directory string     `json:"directory,omitempty"`
	Kind      string     `json:"kind"`
	AppID     string     `json:"appId,omitempty"`
	Messages  []Message  `json:"messages"`
	LatestRun *LatestRun `json:"latestRun,omitempty"`
}

// ConversationPatch is one archive and/or directory change. At least one field
// must be set; a nil field is left unchanged.
type ConversationPatch struct {
	Archived  *bool
	Directory *string
}

// Job is the worker-facing claimed turn. LeaseID fences every write. Purpose
// is a fixed enum from the database, and AppID/ProjectID/ExpectedVersion are
// populated only for PurposePersonalAppBuild. The job never carries message
// text, model output, or credentials.
type Job struct {
	RunID           string
	ConversationID  string
	WorkspaceID     string
	OrgID           string
	OwnerID         string
	LeaseID         string
	Purpose         string
	AppID           string
	ProjectID       string
	ExpectedVersion int
	// Directory is the conversation's workspace-relative working directory.
	// The worker resolves every file tool against it.
	Directory string
}

// ValidationMessage strips the sentinel prefix for user-facing errors.
func ValidationMessage(err error) string {
	if err == nil {
		return ""
	}
	return strings.TrimPrefix(err.Error(), ErrValidation.Error()+": ")
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrValidation, fmt.Sprintf(format, args...))
}

func validUUID(value string) bool {
	_, err := uuid.Parse(strings.TrimSpace(value))
	return err == nil
}

func normalizeClientKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if key == "" || utf8.RuneCountInString(key) > MaxClientKeyRunes || strings.ContainsRune(key, '\x00') {
		return "", invalid("Idempotency-Key is required and must be at most %d characters", MaxClientKeyRunes)
	}
	return key, nil
}

// normalizeMessage trims the user message, bounds it, and hashes the canonical
// text so a replayed Idempotency-Key can be compared without trusting content.
func normalizeMessage(raw string) (string, string, error) {
	message := strings.TrimSpace(raw)
	if message == "" {
		return "", "", invalid("message is required")
	}
	if utf8.RuneCountInString(message) > MaxMessageRunes {
		return "", "", invalid("message must be at most %d characters", MaxMessageRunes)
	}
	if strings.ContainsFunc(message, func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\t' && r != '\r'
	}) {
		return "", "", invalid("message must not contain control characters")
	}
	digest := sha256.Sum256([]byte(message))
	return message, hex.EncodeToString(digest[:]), nil
}

func deriveTitle(message string) string {
	return truncateRunes(strings.Join(strings.Fields(message), " "), MaxTitleRunes)
}

// normalizeDirectory accepts only a clean workspace-relative directory. An
// empty value means the workspace root. The original trimmed value is returned
// so the stored text is exactly what the caller selected.
func normalizeDirectory(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if len(value) > MaxDirectoryBytes {
		return "", invalid("directory must be at most %d bytes", MaxDirectoryBytes)
	}
	if !utf8.ValidString(value) {
		return "", invalid("directory must be valid UTF-8")
	}
	if strings.ContainsFunc(value, unicode.IsControl) {
		return "", invalid("directory must not contain control characters")
	}
	if strings.Contains(value, "\\") {
		return "", invalid("directory must use forward slashes")
	}
	if path.IsAbs(value) || strings.HasPrefix(value, "/") || hasDriveLetter(value) {
		return "", invalid("directory must be relative to the workspace")
	}
	cleaned := path.Clean(value)
	if cleaned != value {
		return "", invalid("directory must be a clean relative path without empty segments")
	}
	for _, segment := range strings.Split(value, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return "", invalid("directory must stay inside the workspace")
		}
	}
	return value, nil
}

func hasDriveLetter(value string) bool {
	if len(value) < 2 || value[1] != ':' {
		return false
	}
	first := value[0]
	return first >= 'a' && first <= 'z' || first >= 'A' && first <= 'Z'
}

// createRequestHash binds the idempotency hash to the directory when one was
// selected. An empty directory keeps the historical message-only hash so
// existing root-conversation replays remain valid.
func createRequestHash(directory, message string) string {
	value := message
	if directory != "" {
		value = directory + "\x00" + message
	}
	digest := sha256.Sum256([]byte(value))
	return hex.EncodeToString(digest[:])
}

func normalizeTool(raw string) (string, error) {
	tool := strings.TrimSpace(raw)
	if tool == "" || utf8.RuneCountInString(tool) > MaxToolNameRunes || strings.ContainsFunc(tool, unicode.IsControl) {
		return "", invalid("tool must be 1-%d single-line characters", MaxToolNameRunes)
	}
	return tool, nil
}

// normalizeArtifactPath accepts only a workspace-relative path; the worker's
// volume layer still resolves it through its own authorization.
func normalizeArtifactPath(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if len(value) > MaxArtifactPathLen || strings.ContainsFunc(value, unicode.IsControl) {
		return "", invalid("artifactPath must be at most %d single-line characters", MaxArtifactPathLen)
	}
	if strings.Contains(value, "\\") || path.IsAbs(value) || strings.HasPrefix(value, "/") {
		return "", invalid("artifactPath must use forward slashes relative to the workspace")
	}
	cleaned := path.Clean(value)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", invalid("artifactPath must stay inside the workspace")
	}
	return cleaned, nil
}

// sanitizeText removes the NUL byte (not representable in PostgreSQL text),
// normalizes invalid UTF-8 through rune conversion, and bounds the rune length
// without splitting a code point.
func sanitizeText(value string, limit int) string {
	runes := []rune(strings.ReplaceAll(value, "\x00", ""))
	if limit > 0 && len(runes) > limit {
		runes = runes[:limit]
	}
	return string(runes)
}

func truncateRunes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}
