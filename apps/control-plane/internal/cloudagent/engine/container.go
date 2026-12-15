package engine

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	containerNamePrefix      = "deos-cloud-agent-"
	containerNameSuffixBytes = 8
	maxRuntimeNameBytes      = 1024
	maxContainerName         = 200
	containerMemory          = "128m"
	containerCPUs            = "0.5"
	containerPIDs            = "64"
	containerUser            = "65532:65532"
)

// container is the node-side process adapter. It shells out to nerdctl or
// docker with an argv slice (never a shell), and speaks the NDJSON protocol
// over the attached stdin/stdout.
type container struct {
	runtime string
	image   string

	// Test seams; nil uses the real runtime.
	command  func(context.Context, []string) *exec.Cmd
	removeFn func(string)
}

// NewContainer validates the runtime CLI and image reference before any run is
// accepted.
func NewContainer(runtime, image string) (Container, error) {
	if runtime == "" || len(runtime) > maxRuntimeNameBytes || strings.ContainsFunc(runtime, unicode.IsControl) {
		return nil, errors.New("cloud agent runtime must name an installed container CLI")
	}
	if _, err := exec.LookPath(runtime); err != nil {
		return nil, errors.New("cloud agent runtime must name an installed container CLI")
	}
	if len(image) > 256 || !imageRef.MatchString(image) {
		return nil, errors.New("cloud agent image must be a valid installed image reference")
	}
	return &container{runtime: runtime, image: image}, nil
}

// Run launches one isolated attempt, relays typed tool requests to tool, and
// saves each acknowledged checkpoint through save. Every attempt gets its own
// random container name, so cleanup removes exactly the container this call
// launched and never a container owned by another attempt.
func (c *container) Run(ctx context.Context, start Start, tool ToolFunc, save SaveCheckpoint) (json.RawMessage, error) {
	if tool == nil {
		return nil, NewError(CodeInvalidRequest, "tool function is required")
	}
	if save == nil {
		return nil, NewError(CodeInvalidRequest, "checkpoint function is required")
	}
	if c.image == "" || !imageRef.MatchString(c.image) {
		return nil, NewError(CodeInvalidRequest, "invalid cloud agent image")
	}
	prepared, steps, err := prepareStart(start)
	if err != nil {
		return nil, err
	}
	name, err := containerName(prepared.RunID)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(ctx, MaxRunDuration)
	defer cancel()

	cmd := c.buildCommand(ctx, c.runArgs(name))
	cmd.WaitDelay = 2 * time.Second
	stderr := &limitedWriter{limit: 4096}
	cmd.Stderr = stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, NewError(CodeRunnerFailed, "prepare container stdin: "+safeMessage(err.Error()))
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, NewError(CodeRunnerFailed, "prepare container stdout: "+safeMessage(err.Error()))
	}
	if err := cmd.Start(); err != nil {
		return nil, NewError(CodeRunnerFailed, "start cloud agent container: "+safeMessage(err.Error()))
	}

	result, runErr := runSession(ctx, prepared, steps, tool, save, stdout, stdin)
	_ = stdin.Close()
	waitErr := cmd.Wait()
	if runErr == nil && waitErr == nil {
		return result, nil
	}

	// The attached CLI may exit before the daemon reaps a cancelled job. Remove
	// only the attempt-unique container name launched above; never prune and
	// never touch another attempt's container.
	c.cleanup(name)

	// A host callback that observed an unknown external delivery outcome stays
	// authoritative even when the runner later crashed or our context expired.
	// The queue must not retry a job that may already have sent raw mail.
	if ErrorCode(runErr) == CodeDeliveryUnknown {
		return nil, runErr
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, contextError(ctxErr)
	}
	if runErr != nil {
		return nil, runErr
	}
	message := "cloud agent container exited without a result"
	if detail := safeMessage(stderr.String()); detail != "" {
		message += ": " + detail
	}
	return nil, NewError(CodeRunnerFailed, message)
}

func (c *container) buildCommand(ctx context.Context, args []string) *exec.Cmd {
	if c.command != nil {
		return c.command(ctx, args)
	}
	return exec.CommandContext(ctx, c.runtime, args...)
}

// containerName derives an attempt-unique container name. The cryptographic
// suffix keeps concurrent attempts of the same run from sharing a container,
// which makes cleanup safe without inspecting or removing pre-existing
// containers.
func containerName(runID string) (string, error) {
	if !runIDPattern.MatchString(runID) {
		return "", NewError(CodeInvalidRequest, "invalid run id")
	}
	var suffix [containerNameSuffixBytes]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", NewError(CodeRunnerFailed, "generate container name")
	}
	name := containerNamePrefix + runID + "-" + hex.EncodeToString(suffix[:])
	if len(name) > maxContainerName {
		return "", NewError(CodeInvalidRequest, "container name exceeds limit")
	}
	return name, nil
}

func (c *container) runArgs(name string) []string {
	return []string{
		"run", "--rm", "-i",
		"--pull=never",
		"--platform", "linux/amd64",
		"--name", name,
		"--network", "none",
		"--memory", containerMemory,
		"--memory-swap", containerMemory,
		"--cpus", containerCPUs,
		"--pids-limit", containerPIDs,
		"--user", containerUser,
		"--read-only",
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges",
		"--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=16m",
		c.image,
	}
}

func (c *container) cleanup(name string) {
	if c.removeFn != nil {
		c.removeFn(name)
		return
	}
	c.remove(name)
}

func (c *container) remove(name string) {
	// Bound cleanup separately from the disconnected request.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.runtime, "rm", "-f", name)
	cmd.WaitDelay = time.Second
	output, err := cmd.CombinedOutput()
	if err == nil {
		return
	}
	if ctx.Err() == nil && strings.Contains(strings.ToLower(string(output)), "no such container") {
		return
	}
	slog.Warn("cloud agent container cleanup failed", "container", name)
}

// runHostSession is the host-side protocol loop with start preparation. Tests
// use it directly to exercise the fake host.
func runHostSession(ctx context.Context, start Start, tool ToolFunc, save SaveCheckpoint, in io.Reader, out io.Writer) (json.RawMessage, error) {
	prepared, steps, err := prepareStart(start)
	if err != nil {
		return nil, err
	}
	return runSession(ctx, prepared, steps, tool, save, in, out)
}

func runSession(ctx context.Context, start Start, steps []step, tool ToolFunc, save SaveCheckpoint, in io.Reader, out io.Writer) (json.RawMessage, error) {
	if tool == nil || save == nil {
		return nil, NewError(CodeInvalidRequest, "tool and checkpoint functions are required")
	}
	state, err := parseCheckpoint(start.Checkpoint, start.Skill, steps)
	if err != nil {
		return nil, err
	}
	if err := validateResumeState(state); err != nil {
		return nil, err
	}
	if err := writeMessage(out, hostMessage{Type: startMessageType, Start: &start}); err != nil {
		return nil, err
	}

	// next is the only step the runner may act on. A step is called at most
	// once and may be checkpointed only after its trusted tool result arrived.
	next := len(state.Completed)
	called := false
	ready := false

	scanner := newScanner(in)
	for {
		if err := ctx.Err(); err != nil {
			return nil, contextError(err)
		}
		if !scanner.Scan() {
			if err := scanner.Err(); err != nil {
				return nil, scanError(err)
			}
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, contextError(ctxErr)
			}
			return nil, NewError(CodeRunnerFailed, "runner exited before returning a result")
		}
		var message runnerMessage
		if err := decodeStrict(scanner.Bytes(), &message); err != nil {
			return nil, NewError(CodeProtocol, "invalid runner message: "+safeMessage(err.Error()))
		}
		if err := message.validate(); err != nil {
			return nil, err
		}

		switch message.Type {
		case toolMessageType:
			step, ok := findStep(steps, message.Key)
			if !ok || step.tool == "" || step.tool != message.Name {
				return nil, NewError(CodeUnknownTool, "runner requested an unknown tool")
			}
			if next >= len(steps) || message.Key != steps[next].key {
				return nil, NewError(CodeProtocol, "runner requested a tool out of order")
			}
			if called {
				return nil, NewError(CodeProtocol, "runner repeated a tool request")
			}
			called = true

			result, callErr := tool(ctx, message.Name, message.Key, message.Args)
			if callErr != nil {
				// A delivery-unknown callback is a known external outcome and
				// must survive any later runner crash or cancellation.
				if ErrorCode(callErr) == CodeDeliveryUnknown {
					return nil, callErr
				}
				if ctxErr := ctx.Err(); ctxErr != nil {
					return nil, contextError(ctxErr)
				}
				response := hostMessage{Type: toolResultType, Key: message.Key, Error: encodeHostWireError(callErr)}
				if err := writeMessage(out, response); err != nil {
					return nil, err
				}
				continue
			}
			if len(result) == 0 || !isJSONObject(result) || len(result) > maxToolResultBytes {
				response := hostMessage{
					Type:  toolResultType,
					Key:   message.Key,
					Error: &wireError{Code: CodeToolFailed, Message: "tool returned an invalid result"},
				}
				if err := writeMessage(out, response); err != nil {
					return nil, err
				}
				continue
			}
			updated, err := applyToolResult(state, start, step, result)
			if err != nil {
				response := hostMessage{
					Type:  toolResultType,
					Key:   message.Key,
					Error: &wireError{Code: CodeToolFailed, Message: "tool returned an invalid result"},
				}
				if err := writeMessage(out, response); err != nil {
					return nil, err
				}
				continue
			}
			state = updated
			ready = true
			if err := writeMessage(out, hostMessage{Type: toolResultType, Key: message.Key, Result: append(json.RawMessage(nil), result...)}); err != nil {
				return nil, err
			}
		case checkpointType:
			step, ok := findStep(steps, message.Key)
			if !ok {
				return nil, NewError(CodeProtocol, "runner checkpointed an unknown step")
			}
			if next >= len(steps) || message.Key != steps[next].key {
				return nil, NewError(CodeProtocol, "runner checkpointed a step out of order")
			}
			if step.tool != "" && !ready {
				return nil, NewError(CodeProtocol, "runner checkpointed before a successful tool result")
			}
			expected := state
			if step.tool == "" {
				expected, err = applyInternalResult(state, step)
				if err != nil {
					return nil, NewError(CodeProtocol, "runner checkpointed an invalid internal result")
				}
			}
			saved, err := parseCheckpoint(message.State, start.Skill, steps)
			if err != nil {
				return nil, NewError(CodeProtocol, "runner sent an invalid checkpoint")
			}
			want := checkpointFor(start.Skill, steps, next+1, &runState{
				Source:         expected.Source,
				Markdown:       expected.Markdown,
				Path:           expected.Path,
				DeliveryStatus: expected.DeliveryStatus,
			})
			if !sameCheckpoint(saved, want) {
				return nil, NewError(CodeProtocol, "checkpoint does not match the recorded tool result")
			}
			canonical, err := json.Marshal(want)
			if err != nil {
				return nil, NewError(CodeProtocol, "encode checkpoint")
			}
			if err := save(ctx, canonical); err != nil {
				if ctxErr := ctx.Err(); ctxErr != nil {
					return nil, contextError(ctxErr)
				}
				return nil, wrapError(err, CodeCheckpointFailed)
			}
			if err := writeMessage(out, hostMessage{Type: checkpointAckType, Key: message.Key}); err != nil {
				return nil, err
			}
			state = want
			next++
			called = false
			ready = false
		case resultMessageType:
			if next != len(steps) {
				return nil, NewError(CodeProtocol, "runner returned a result before completing every step")
			}
			result, err := normalizeResult(message.Result)
			if err != nil {
				return nil, err
			}
			var decoded Result
			if err := decodeStrict(result, &decoded); err != nil {
				return nil, NewError(CodeProtocol, "invalid terminal result")
			}
			status := state.DeliveryStatus
			if status == "" {
				status = "skipped"
			}
			if !validPath(state.Path) || decoded.Path != state.Path || decoded.DeliveryStatus != status {
				return nil, NewError(CodeProtocol, "terminal result does not match the recorded steps")
			}
			return result, nil
		case errorMessageType:
			return nil, &Error{Code: message.Error.Code, Message: message.Error.Message}
		}
	}
}

// validateResumeState rejects a checkpoint whose recorded content cannot have
// come from the completed prefix of the step sequence.
func validateResumeState(state checkpointState) error {
	done := make(map[string]bool, len(state.Completed))
	for _, key := range state.Completed {
		done[key] = true
	}
	summarized := done[StepModelSummarize] || done[StepCSVSummarize]
	read := done[StepSourcesRead] || done[StepFilesRead]
	if state.Source != "" && !read {
		return NewError(CodeInvalidRequest, "checkpoint has source before a read step")
	}
	if state.Path != "" && !done[StepFilesWrite] {
		return NewError(CodeInvalidRequest, "checkpoint has an output path before files.write")
	}
	if state.DeliveryStatus != "" && !done[StepMailSend] {
		return NewError(CodeInvalidRequest, "checkpoint has a delivery status before mail.send")
	}
	if state.Markdown != "" && !summarized {
		return NewError(CodeInvalidRequest, "checkpoint has markdown before a summary step")
	}
	if summarized && strings.TrimSpace(state.Markdown) == "" {
		return NewError(CodeInvalidRequest, "checkpoint is missing summarized markdown")
	}
	if summarized && state.Source != "" {
		return NewError(CodeInvalidRequest, "checkpoint retains source after summarization")
	}
	if state.Skill == SkillDailyBrief && len(state.Markdown) > maxDailyBriefMarkdownBytes {
		return NewError(CodeInvalidRequest, "checkpoint markdown exceeds the daily brief limit")
	}
	if done[StepFilesWrite] && !validPath(state.Path) {
		return NewError(CodeInvalidRequest, "checkpoint is missing an output path")
	}
	if done[StepMailSend] && !validStatus(state.DeliveryStatus) {
		return NewError(CodeInvalidRequest, "checkpoint is missing a delivery status")
	}
	return nil
}

// applyToolResult advances the trusted state using the result the host itself
// returned to the runner. It mirrors the runner transformation exactly, so a
// checkpoint that does not match is fabricated or out of order.
func applyToolResult(state checkpointState, start Start, step step, raw json.RawMessage) (checkpointState, error) {
	switch step.key {
	case StepSourcesRead, StepFilesRead:
		var result contentResult
		if err := decodeStrict(raw, &result); err != nil || result.Content == nil || len(*result.Content) > maxSourceBytes {
			return state, errors.New("invalid content result")
		}
		state.Source = *result.Content
	case StepModelSummarize:
		var result contentResult
		if err := decodeStrict(raw, &result); err != nil || result.Content == nil || strings.TrimSpace(*result.Content) == "" {
			return state, errors.New("invalid content result")
		}
		limit := maxMarkdownBytes
		if start.Skill == SkillDailyBrief {
			limit = maxDailyBriefMarkdownBytes
		}
		if len(*result.Content) > limit {
			return state, errors.New("content exceeds limit")
		}
		if start.Skill == SkillDailyBrief {
			state.Markdown = attachSourceReferences(*result.Content, start.Spec, state.Source)
		} else {
			state.Markdown = *result.Content
		}
		state.Source = ""
	case StepFilesWrite:
		var result pathResult
		if err := decodeStrict(raw, &result); err != nil || result.Path == nil || !validPath(*result.Path) {
			return state, errors.New("invalid path result")
		}
		state.Path = *result.Path
	case StepMailSend:
		var result statusResult
		if err := decodeStrict(raw, &result); err != nil || result.Status == nil || !validStatus(*result.Status) {
			return state, errors.New("invalid status result")
		}
		state.DeliveryStatus = *result.Status
	default:
		return state, errors.New("step does not accept a tool result")
	}
	return state, nil
}

// applyInternalResult mirrors the trusted local CSV summary. The internal step
// never crosses the protocol as a tool.
func applyInternalResult(state checkpointState, step step) (checkpointState, error) {
	if step.tool != "" || step.key != StepCSVSummarize {
		return state, errors.New("step is not an internal step")
	}
	summary, err := summarizeCSV(state.Source)
	if err != nil {
		return state, err
	}
	state.Markdown = summary
	state.Source = ""
	return state, nil
}

func sameCheckpoint(a, b checkpointState) bool {
	return a.Version == b.Version &&
		a.Skill == b.Skill &&
		slices.Equal(a.Completed, b.Completed) &&
		a.Source == b.Source &&
		a.Markdown == b.Markdown &&
		a.Path == b.Path &&
		a.DeliveryStatus == b.DeliveryStatus
}

func findStep(steps []step, key string) (step, bool) {
	for _, candidate := range steps {
		if candidate.key == key {
			return candidate, true
		}
	}
	return step{}, false
}

func normalizeResult(raw json.RawMessage) (json.RawMessage, error) {
	var result Result
	if err := decodeStrict(raw, &result); err != nil {
		return nil, NewError(CodeProtocol, "invalid terminal result")
	}
	if !validPath(result.Path) || !validStatus(result.DeliveryStatus) {
		return nil, NewError(CodeProtocol, "invalid terminal result")
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil, NewError(CodeProtocol, "invalid terminal result")
	}
	return encoded, nil
}

func wrapError(err error, code string) error {
	if err == nil {
		return nil
	}
	var typed *Error
	if errors.As(err, &typed) && typed.Code != "" {
		return err
	}
	return &Error{Code: code, Message: safeMessage(err.Error()), Cause: err}
}

type limitedWriter struct {
	mu    sync.Mutex
	limit int
	buf   bytes.Buffer
}

func (w *limitedWriter) Write(data []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	written := len(data)
	if remaining := w.limit - w.buf.Len(); remaining > 0 {
		if len(data) > remaining {
			data = data[:remaining]
		}
		_, _ = w.buf.Write(data)
	}
	return written, nil
}

func (w *limitedWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.String()
}
