package engine

import (
	"bytes"
	"encoding/json"
)

// checkpointState is the durable resume state. Completed is always a prefix of
// the deterministic step sequence for the current skill, so a restart can
// safely skip every acknowledged step.
type checkpointState struct {
	Version        int      `json:"version"`
	Skill          string   `json:"skill"`
	Completed      []string `json:"completed,omitempty"`
	Source         string   `json:"source,omitempty"`
	Markdown       string   `json:"markdown,omitempty"`
	Path           string   `json:"path,omitempty"`
	DeliveryStatus string   `json:"deliveryStatus,omitempty"`
}

func parseCheckpoint(raw json.RawMessage, skill string, steps []step) (checkpointState, error) {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return checkpointState{Version: checkpointVersion, Skill: skill}, nil
	}
	if len(raw) > maxCheckpointBytes {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint exceeds limit")
	}
	if !isJSONObject(raw) {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint must be a JSON object")
	}
	var state checkpointState
	if err := decodeStrict(raw, &state); err != nil {
		return checkpointState{}, NewError(CodeInvalidRequest, "invalid checkpoint: "+safeMessage(err.Error()))
	}
	if state.Version != checkpointVersion || state.Skill != skill {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint does not match this run")
	}
	if len(state.Completed) > len(steps) {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint has too many completed steps")
	}
	for i, key := range state.Completed {
		if steps[i].key != key {
			return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint step order is invalid")
		}
	}
	if len(state.Source) > maxSourceBytes || len(state.Markdown) > maxMarkdownBytes {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint content exceeds limit")
	}
	if state.Path != "" && !validPath(state.Path) {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint path is invalid")
	}
	if state.DeliveryStatus != "" && !validStatus(state.DeliveryStatus) {
		return checkpointState{}, NewError(CodeInvalidRequest, "checkpoint delivery status is invalid")
	}
	return state, nil
}

func checkpointFor(skill string, steps []step, completed int, state *runState) checkpointState {
	keys := make([]string, completed)
	for i := 0; i < completed; i++ {
		keys[i] = steps[i].key
	}
	return checkpointState{
		Version:        checkpointVersion,
		Skill:          skill,
		Completed:      keys,
		Source:         state.Source,
		Markdown:       state.Markdown,
		Path:           state.Path,
		DeliveryStatus: state.DeliveryStatus,
	}
}

// prepareStart validates the trusted start payload and canonicalizes the
// checkpoint so unknown fields never reach the container.
func prepareStart(start Start) (Start, []step, error) {
	if !runIDPattern.MatchString(start.RunID) {
		return Start{}, nil, NewError(CodeInvalidRequest, "invalid run id")
	}
	if err := validateSpec(start.Skill, start.Spec); err != nil {
		return Start{}, nil, err
	}
	steps, err := stepsFor(start.Skill, start.Spec)
	if err != nil {
		return Start{}, nil, err
	}
	state, err := parseCheckpoint(start.Checkpoint, start.Skill, steps)
	if err != nil {
		return Start{}, nil, err
	}
	if err := validateResumeState(state); err != nil {
		return Start{}, nil, err
	}
	if len(start.Checkpoint) == 0 || bytes.Equal(bytes.TrimSpace(start.Checkpoint), []byte("null")) {
		start.Checkpoint = nil
	} else {
		raw, err := json.Marshal(state)
		if err != nil || len(raw) > maxCheckpointBytes {
			return Start{}, nil, NewError(CodeInvalidRequest, "checkpoint exceeds limit")
		}
		start.Checkpoint = raw
	}
	return start, steps, nil
}
