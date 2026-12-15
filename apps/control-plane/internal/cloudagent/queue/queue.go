// Package queue implements the durable control-plane queue for the 七曜巡星
// cloud agent engine.
//
// The package deliberately owns only the run lifecycle: plans, immutable per-run
// specification snapshots, leases, checkpoints, cancellation, and a small
// side-effect journal. Executors live outside the package and are injected
// through Execute. No generic command or arbitrary outbound URL is accepted.
//
// Public surface:
//
//	NewStore(appPool) *Store                       // tenant-scoped API reads/writes
//	NewSchedulerStore(ownerPool) *SchedulerStore   // cross-tenant worker operations
//	NewWorker(store, executor, opts...) *Worker    // durable worker loop
//	(*Worker).Run(ctx)                             // blocks until ctx is done
//	Execute func(context.Context, Job, func(context.Context, json.RawMessage) error) (json.RawMessage, error)
//	NewGuard(store) *Guard                         // claim/complete a side effect under a lease
//	(*SchedulerStore).CheckLease(ctx, job) error   // read-only active-lease fence
//
// The worker uses PostgreSQL for every coordination decision: a run is claimed
// through a partial unique index (one active attempt per workspace), leases are
// renewed while the executor runs, checkpoints and completion are fenced by the
// lease ID, and an expired lease is recovered by the next worker.
package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"path"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/schedule"
)

const (
	SkillDailyBrief = "daily-brief"
	SkillCSVSummary = "csv-summary"
)

const (
	TriggerManual   = "manual"
	TriggerSchedule = "schedule"
)

// Run lifecycle. waiting_confirmation is intentionally not part of V0: a run
// either finishes, fails, is canceled, or is parked as needs_review when an
// external delivery outcome cannot be determined.
const (
	StatusQueued      = "queued"
	StatusRunning     = "running"
	StatusSucceeded   = "succeeded"
	StatusFailed      = "failed"
	StatusCanceled    = "canceled"
	StatusNeedsReview = "needs_review"
)

const (
	DeliveryNone    = ""
	DeliverySending = "sending"
	DeliverySent    = "sent"
	DeliveryFailed  = "failed"
	DeliveryUnknown = "unknown"
)

const (
	DefaultMaxAttempts    = 3
	DefaultLeaseTTL       = 3 * time.Minute
	DefaultHeartbeat      = 10 * time.Second
	DefaultMaxRunDuration = 30 * time.Minute
	DefaultQueueLimit     = 20
	DefaultRunListLimit   = 20
	MaxRunListLimit       = 100
)

// Errors are sentinels so callers can map them to HTTP responses or retry
// decisions. Validation errors wrap ErrValidation and carry a human-readable
// message through ValidationMessage.
var (
	ErrValidation         = errors.New("invalid cloud agent input")
	ErrPlanRequired       = errors.New("cloud agent plan is required")
	ErrPlanChanged        = errors.New("cloud agent plan changed")
	ErrQueueFull          = errors.New("cloud agent queue is full")
	ErrWorkspaceForbidden = errors.New("workspace is not an owned personal workspace")
	ErrRunNotFound        = errors.New("cloud agent run not found")
	ErrNotFound           = errors.New("cloud agent resource not found")
	ErrRunTerminal        = errors.New("cloud agent run is already terminal")
	ErrLeaseLost          = errors.New("cloud agent lease is no longer active")
	ErrDeliveryUnknown    = errors.New("external delivery outcome is unknown")
)

// Spec is the immutable input snapshot stored on each run. The set of fields is
// fixed by V0 skills; callers cannot inject commands or outbound URLs.
type Spec struct {
	Topic      string `json:"topic,omitempty"`
	SourcePath string `json:"sourcePath,omitempty"`
	Recipient  string `json:"recipient,omitempty"`
}

// PlanInput is the write body for a plan. Skill comes from the URL path.
//
// Weekdays selects ISO weekdays (1=Monday ... 7=Sunday) and is optional. A
// present pointer, including a pointer to an empty slice, is an explicit client
// choice; an empty slice means every day. A nil pointer means the caller omitted
// the field (or sent null), so updates must retain the stored selection and new
// plans default to daily.
type PlanInput struct {
	Enabled  bool   `json:"enabled"`
	Time     string `json:"time"`
	Timezone string `json:"timezone"`
	Weekdays *[]int `json:"weekdays,omitempty"`
	Spec     Spec   `json:"spec"`
}

// RunInput is the manual run-now body. The spec is always snapshotted from the
// saved plan so a caller cannot substitute input at enqueue time.
//
// ExpectedPlan is an optional create-only precondition. Omitting it preserves
// the original enqueue behavior; providing it asserts the caller's view of the
// plan and lets the server reject a stale queued action.
type RunInput struct {
	Skill        string        `json:"skill"`
	ExpectedPlan *ExpectedPlan `json:"expectedPlan,omitempty"`
}

// ExpectedPlan is an optional precondition for a manual run. When provided both
// fields are required. Spec is normalized with the same rules as a plan write
// and compared to the locked plan snapshot (or to the immutable spec already
// stored on an idempotently replayed run). Enabled is checked only while a new
// run is being created because runs do not store the plan's enabled state.
type ExpectedPlan struct {
	Enabled *bool `json:"enabled"`
	Spec    *Spec `json:"spec"`
}

// NormalizedPlan is the validated, canonical plan form persisted by the store.
//
// Weekdays is sorted ascending and holds ISO weekday numbers (1=Monday ...
// 7=Sunday); an empty slice means daily. WeekdaysSet reports whether the write
// body explicitly supplied the field. When it is false the store must resolve
// Weekdays from the existing plan before persisting (daily when no plan exists);
// NextRunAt is a daily provisional value until that resolution happens.
type NormalizedPlan struct {
	Skill       string
	Enabled     bool
	Time        string
	Timezone    string
	Weekdays    []int
	WeekdaysSet bool
	Spec        json.RawMessage
	NextRunAt   *time.Time
}

// Plan is a durable per-workspace, per-skill schedule.
type Plan struct {
	ID          string          `json:"id"`
	OrgID       string          `json:"orgId"`
	OwnerID     string          `json:"ownerId"`
	WorkspaceID string          `json:"workspaceId"`
	Skill       string          `json:"skill"`
	Enabled     bool            `json:"enabled"`
	Time        string          `json:"time"`
	Timezone    string          `json:"timezone"`
	Weekdays    []int           `json:"weekdays,omitempty"`
	Spec        json.RawMessage `json:"spec"`
	NextRunAt   *time.Time      `json:"nextRunAt,omitempty"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
}

// Run is one immutable-trigger execution record.
type Run struct {
	ID             string          `json:"id"`
	OrgID          string          `json:"orgId"`
	OwnerID        string          `json:"ownerId"`
	WorkspaceID    string          `json:"workspaceId"`
	Skill          string          `json:"skill"`
	Trigger        string          `json:"trigger"`
	Status         string          `json:"status"`
	Spec           json.RawMessage `json:"spec"`
	Checkpoint     json.RawMessage `json:"checkpoint,omitempty"`
	Result         json.RawMessage `json:"result,omitempty"`
	Error          string          `json:"error,omitempty"`
	DeliveryStatus string          `json:"deliveryStatus,omitempty"`
	Attempts       int             `json:"attempts"`
	ClientKey      string          `json:"clientKey,omitempty"`
	ScheduledAt    *time.Time      `json:"scheduledAt,omitempty"`
	CreatedAt      time.Time       `json:"createdAt"`
	StartedAt      *time.Time      `json:"startedAt,omitempty"`
	FinishedAt     *time.Time      `json:"finishedAt,omitempty"`
	UpdatedAt      time.Time       `json:"updatedAt"`
}

// Job is the worker-facing execution view. LeaseID and Attempt are the fencing
// identity: every checkpoint and completion must present them.
type Job struct {
	ID          string
	OrgID       string
	OwnerID     string
	WorkspaceID string
	Skill       string
	Spec        json.RawMessage
	Checkpoint  json.RawMessage
	Attempt     int
	LeaseID     string
}

// Execute runs one job. The checkpoint callback persists a JSON checkpoint under
// the active lease; executors should call it before resumable side effects and
// must return ErrDeliveryUnknown (possibly wrapped) when an external effect may
// have happened but its receipt cannot be verified.
type Execute func(context.Context, Job, func(context.Context, json.RawMessage) error) (json.RawMessage, error)

// EffectStatus is the journal state of one named external effect.
type EffectStatus string

const (
	EffectPending EffectStatus = "pending"
	EffectSending EffectStatus = "sending"
	EffectSent    EffectStatus = "sent"
	EffectFailed  EffectStatus = "failed"
	EffectUnknown EffectStatus = "unknown"
)

// EffectKey returns the stable idempotency key for a run/effect pair. Executors
// should use the same key with an idempotent provider (for example an SMTP
// Message-ID) so a retryable effect cannot silently duplicate.
func EffectKey(runID, effectID string) string {
	return runID + ":" + effectID
}

// ValidSkill reports whether the skill is part of the V0 allowlist.
func ValidSkill(skill string) bool {
	switch strings.TrimSpace(skill) {
	case SkillDailyBrief, SkillCSVSummary:
		return true
	default:
		return false
	}
}

// ValidationMessage strips the sentinel prefix for user-facing errors.
func ValidationMessage(err error) string {
	if err == nil {
		return ""
	}
	prefix := ErrValidation.Error() + ": "
	return strings.TrimPrefix(err.Error(), prefix)
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrValidation, fmt.Sprintf(format, args...))
}

// NormalizePlan validates and canonicalizes a plan write. It never trusts an
// owner or workspace from the body; the caller supplies them from claims and
// the existing workspace access check.
func NormalizePlan(skill string, input PlanInput, now time.Time) (NormalizedPlan, error) {
	skill = strings.TrimSpace(skill)
	if !ValidSkill(skill) {
		return NormalizedPlan{}, invalid("skill must be daily-brief or csv-summary")
	}
	input.Time = strings.TrimSpace(input.Time)
	input.Timezone = strings.TrimSpace(input.Timezone)

	if input.Timezone == "" || input.Timezone == "Local" || len(input.Timezone) > 80 {
		return NormalizedPlan{}, invalid("timezone must be a valid IANA timezone")
	}
	location, err := schedule.LoadLocation(input.Timezone)
	if err != nil {
		return NormalizedPlan{}, invalid("timezone %q is not a valid IANA timezone", input.Timezone)
	}
	input.Timezone = location.String()

	parsed, err := time.Parse("15:04", input.Time)
	if err != nil || parsed.Format("15:04") != input.Time {
		return NormalizedPlan{}, invalid("time must be 24-hour HH:MM")
	}

	spec, err := normalizeSpec(skill, input.Spec)
	if err != nil {
		return NormalizedPlan{}, err
	}

	var weekdays []int
	weekdaysSet := false
	if input.Weekdays != nil {
		normalized, err := normalizeWeekdays(*input.Weekdays)
		if err != nil {
			return NormalizedPlan{}, err
		}
		weekdays = normalized
		weekdaysSet = true
	}

	draft := NormalizedPlan{
		Skill:       skill,
		Enabled:     input.Enabled,
		Time:        input.Time,
		Timezone:    input.Timezone,
		Weekdays:    weekdays,
		WeekdaysSet: weekdaysSet,
		Spec:        spec,
	}
	if input.Enabled {
		// When weekdays were omitted this is a daily provisional value; the
		// store replaces it after resolving the persisted selection.
		next, err := NextOccurrence(input.Time, input.Timezone, weekdays, now)
		if err != nil {
			return NormalizedPlan{}, invalid("cannot compute next run: %v", err)
		}
		draft.NextRunAt = &next
	}
	return draft, nil
}

func normalizeSpec(skill string, spec Spec) (json.RawMessage, error) {
	spec.Topic = strings.TrimSpace(spec.Topic)
	spec.SourcePath = strings.TrimSpace(spec.SourcePath)
	spec.Recipient = strings.TrimSpace(spec.Recipient)

	switch skill {
	case SkillDailyBrief:
		if spec.Topic == "" || utf8.RuneCountInString(spec.Topic) > 120 || strings.ContainsFunc(spec.Topic, unicode.IsControl) {
			return nil, invalid("topic must be 1-120 single-line characters")
		}
		if spec.SourcePath != "" {
			normalized, err := normalizeSourcePath(spec.SourcePath)
			if err != nil {
				return nil, err
			}
			spec.SourcePath = normalized
		}
	case SkillCSVSummary:
		if spec.SourcePath == "" {
			return nil, invalid("sourcePath is required for csv-summary")
		}
		normalized, err := normalizeSourcePath(spec.SourcePath)
		if err != nil {
			return nil, err
		}
		spec.SourcePath = normalized
		if spec.Topic != "" && (utf8.RuneCountInString(spec.Topic) > 120 || strings.ContainsFunc(spec.Topic, unicode.IsControl)) {
			return nil, invalid("topic must be at most 120 single-line characters")
		}
	default:
		return nil, invalid("skill must be daily-brief or csv-summary")
	}

	if spec.Recipient != "" && !validMailbox(spec.Recipient) {
		return nil, invalid("recipient must be a single valid email address")
	}

	raw, err := json.Marshal(spec)
	if err != nil {
		return nil, invalid("spec is not serializable")
	}
	return raw, nil
}

// equalSpecJSON compares two JSON snapshots by value. PostgreSQL jsonb reads
// back canonical text whose whitespace and key order differ from json.Marshal,
// so byte equality would reject an otherwise identical spec.
func equalSpecJSON(left, right json.RawMessage) bool {
	var leftValue, rightValue any
	if err := json.Unmarshal(left, &leftValue); err != nil {
		return false
	}
	if err := json.Unmarshal(right, &rightValue); err != nil {
		return false
	}
	return reflect.DeepEqual(leftValue, rightValue)
}

// normalizeSourcePath keeps the snapshot workspace-relative. The executor still
// resolves it through the authorized workspace volume; this only rejects inputs
// that could never be a safe workspace-relative path.
func normalizeSourcePath(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 1024 {
		return "", invalid("sourcePath must be 1-1024 characters")
	}
	if strings.ContainsAny(value, "\x00\r\n") || strings.ContainsFunc(value, unicode.IsControl) {
		return "", invalid("sourcePath must be a single-line workspace path")
	}
	if strings.Contains(value, "\\") {
		return "", invalid("sourcePath must use forward slashes")
	}
	if path.IsAbs(value) || strings.HasPrefix(value, "/") {
		return "", invalid("sourcePath must be relative to the workspace")
	}
	cleaned := path.Clean(value)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", invalid("sourcePath must stay inside the workspace")
	}
	return cleaned, nil
}

func validMailbox(value string) bool {
	if len(value) > 254 || strings.ContainsAny(value, "\r\n\x00") {
		return false
	}
	address, err := mail.ParseAddress(value)
	return err == nil && address.Address == value
}

// normalizeWeekdays validates ISO weekday numbers and returns a sorted copy.
// An empty slice denotes daily and is preserved as such.
func normalizeWeekdays(weekdays []int) ([]int, error) {
	if len(weekdays) > 7 {
		return nil, invalid("weekdays must contain at most 7 distinct days")
	}
	seen := make([]bool, 8)
	normalized := make([]int, 0, len(weekdays))
	for _, day := range weekdays {
		if day < 1 || day > 7 {
			return nil, invalid("weekdays must be ISO weekdays 1 (Monday) through 7 (Sunday)")
		}
		if seen[day] {
			return nil, invalid("weekdays must not contain duplicates")
		}
		seen[day] = true
		normalized = append(normalized, day)
	}
	sort.Ints(normalized)
	return normalized, nil
}

// NextDaily returns the next UTC occurrence strictly after the supplied time.
func NextDaily(clock, timezone string, after time.Time) (time.Time, error) {
	parsed, err := time.Parse("15:04", clock)
	if err != nil {
		return time.Time{}, err
	}
	expression := fmt.Sprintf("%d %d * * *", parsed.Minute(), parsed.Hour())
	parsedSchedule, err := schedule.Parse(expression, timezone)
	if err != nil {
		return time.Time{}, err
	}
	next, err := parsedSchedule.Next(after)
	if err != nil {
		return time.Time{}, err
	}
	return next.UTC(), nil
}

// NextOccurrence returns the next UTC occurrence strictly after the supplied
// time for the given clock and ISO weekdays (1=Monday ... 7=Sunday). A nil or
// empty weekdays slice means every day and delegates to NextDaily, so the daily
// and weekly paths share the same wall-clock DST semantics: nonexistent local
// times are skipped and a repeated local time fires only at its first
// occurrence. Weekday schedules use the same cron evaluator as the daily path.
func NextOccurrence(clock, timezone string, weekdays []int, after time.Time) (time.Time, error) {
	normalized, err := normalizeWeekdays(weekdays)
	if err != nil {
		return time.Time{}, err
	}
	if len(normalized) == 0 {
		return NextDaily(clock, timezone, after)
	}

	parsed, err := time.Parse("15:04", clock)
	if err != nil {
		return time.Time{}, err
	}
	// The cron evaluator uses 0 (or 7) for Sunday, while ISO uses 7.
	days := make([]string, len(normalized))
	for index, day := range normalized {
		days[index] = strconv.Itoa(day % 7)
	}
	expression := fmt.Sprintf("%d %d * * %s", parsed.Minute(), parsed.Hour(), strings.Join(days, ","))
	parsedSchedule, err := schedule.Parse(expression, timezone)
	if err != nil {
		return time.Time{}, err
	}
	next, err := parsedSchedule.Next(after)
	if err != nil {
		return time.Time{}, err
	}
	return next.UTC(), nil
}

func normalizeEffectID(effectID string) (string, error) {
	effectID = strings.TrimSpace(effectID)
	if effectID == "" || len(effectID) > 128 || strings.ContainsFunc(effectID, unicode.IsControl) {
		return "", invalid("effectID must be 1-128 single-line characters")
	}
	return effectID, nil
}
