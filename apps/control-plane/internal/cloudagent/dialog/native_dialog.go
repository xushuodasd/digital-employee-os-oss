package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/qiyaoengine"
)

type nativeCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}
type nativeMessage struct {
	Role    string       `json:"role"`
	Content string       `json:"content"`
	Calls   []nativeCall `json:"tool_calls,omitempty"`
	CallID  string       `json:"tool_call_id,omitempty"`
}

var errAppHandled = errors.New("dialog app request completed")

func runPiDialog(ctx context.Context, cfg RunnerConfig, initial []ChatMessage, skills skillSet, maxCalls, maxContext int) (Result, error) {
	messages, err := json.Marshal(initial)
	if err != nil {
		return Result{}, err
	}
	declarations := make([]qiyaoengine.Tool, 0, len(skills))
	for _, s := range skills {
		fields := make(map[string]string, len(s.Parameters.Properties))
		var optional []string
		for key := range s.Parameters.Properties {
			fields[key] = ""
			if !slices.Contains(s.Parameters.Required, key) {
				optional = append(optional, key)
			}
		}
		declarations = append(declarations, qiyaoengine.Tool{
			Name: s.Name, Description: s.Description, Fields: fields, Optional: optional, AllowEmpty: true,
		})
	}
	var limits *qiyaoengine.Limits
	if cfg.ContextTokens > 0 || cfg.MaxOutputTokens > 0 {
		limits = &qiyaoengine.Limits{ContextWindow: cfg.ContextTokens, MaxOutputTokens: cfg.MaxOutputTokens}
	}
	artifact := ""
	var appReply string
	seen := make(map[string]bool, maxCalls)
	active := skills
	followupSkills := slices.Clone(skills).withoutBuild()
	result, err := qiyaoengine.Run(ctx, qiyaoengine.Config{
		Messages: messages, Tools: declarations, Model: cfg.ModelID, Limits: limits, MaxModelCalls: maxCalls,
		RetryableModelError: func(err error) bool {
			var official *dialogofficial.Error
			return errors.As(err, &official) && official.Code == dialogofficial.CodeUnavailable
		},
		Ask: func(ctx context.Context, step int, messages, tools json.RawMessage) (json.RawMessage, error) {
			if err := cfg.Check(ctx); err != nil {
				return nil, err
			}
			messages, err := prepareNativeHistory(messages, maxContext)
			if err != nil {
				return nil, err
			}
			var advertised []json.RawMessage
			if err := json.Unmarshal(tools, &advertised); err != nil {
				return nil, qiyaoengine.ErrProtocol
			}
			active = skills
			if len(advertised) == 0 {
				active = nil // Pi context compaction has no access to tools.
			} else if step > 1 && len(followupSkills) < len(skills) {
				active = followupSkills
				tools, err = json.Marshal(active)
				if err != nil {
					return nil, err
				}
			}
			turn, err := cfg.Native(ctx, step, messages, tools)
			if err != nil {
				return nil, err
			}
			if err := prepareNativeTurn(&turn, step, active, maxCalls-len(seen), seen); err != nil {
				logActionRejection(cfg, step, err)
				return nil, err
			}
			return json.Marshal(turn)
		},
		CallTool: func(ctx context.Context, name string, args map[string]string) (any, error) {
			selected, ok := active.byName(name)
			if !ok {
				return nil, actionRejection("unavailable_skill")
			}
			payload, err := json.Marshal(args)
			if err != nil {
				return nil, err
			}
			action, err := selected.action(string(payload))
			if err != nil {
				return nil, err
			}
			observation, outcome, err := executeSkill(ctx, cfg, selected, action)
			if err != nil {
				return nil, err
			}
			if reply, done := appResult(action, outcome); done {
				appReply = reply
				return nil, errAppHandled
			}
			if outcome.artifact != "" {
				artifact = outcome.artifact
			}
			return observation, nil
		},
	})
	switch {
	case errors.Is(err, errAppHandled):
		return Result{Content: appReply}, nil
	case errors.Is(err, qiyaoengine.ErrCallLimit):
		return Result{}, ErrStepLimit
	case err != nil:
		return Result{}, err
	default:
		return Result{Content: result.Text, ArtifactPath: artifact}, nil
	}
}

func prepareNativeTurn(turn *dialogofficial.ToolTurn, step int, skills skillSet, remaining int, seen map[string]bool) error {
	if turn.Finish == "length" {
		return &dialogofficial.Error{Code: dialogofficial.CodeOutputTokenLimit}
	}
	var calls []nativeCall
	if len(turn.ToolCalls) > 0 && json.Unmarshal(turn.ToolCalls, &calls) != nil {
		return actionRejection("invalid_tool_calls")
	}
	if len(calls) == 0 {
		turn.ToolCalls = nil
		if turn.Finish != "stop" && turn.Finish != "" {
			return actionRejection("incomplete_native_reply")
		}
		if strings.HasPrefix(strings.TrimSpace(turn.Text), "<｜｜DSML｜｜") {
			return actionRejection("markup")
		}
		_, err := validateAction(actionFields{Action: ActionFinal, Content: &turn.Text})
		return err
	}
	if turn.Finish != "tool_calls" {
		return actionRejection("incomplete_native_call")
	}
	if len(calls) > remaining {
		return ErrStepLimit
	}
	// Reject a malformed batch before any sibling can run.
	for _, c := range calls {
		if strings.TrimSpace(c.ID) != c.ID || validateText(c.ID, 128) != nil || strings.ContainsAny(c.ID, "\t\r\n") || seen[c.ID] || c.Type != "function" {
			return actionRejection("invalid_call_id_or_type")
		}
		skill, ok := skills.byName(c.Function.Name)
		if !ok {
			return actionRejection("unavailable_skill")
		}
		action, err := skill.action(c.Function.Arguments)
		if err != nil {
			return err
		}
		if len(calls) > 1 && action.argErr != nil {
			return actionRejection("invalid_arguments")
		}
		if (isAppSubmission(action.Kind) || action.Kind == ActionManagePersonalApp) && (len(calls) != 1 || step != 1) {
			return actionRejection("invalid_build_selection")
		}
		seen[c.ID] = true
	}
	turn.Text = ""
	return nil
}

func prepareNativeHistory(raw json.RawMessage, limit int) (json.RawMessage, error) {
	var messages []nativeMessage
	if err := json.Unmarshal(raw, &messages); err != nil {
		return nil, qiyaoengine.ErrProtocol
	}
	// Keep model-sized write arguments out of future gateway calls. Pi still
	// validates and executes the original arguments from the model's turn.
	for _, m := range messages {
		for i, call := range m.Calls {
			var args map[string]string
			if json.Unmarshal([]byte(call.Function.Arguments), &args) == nil {
				if _, ok := args["content"]; ok {
					args["content"] = "[previous write content omitted]"
					compact, _ := json.Marshal(args)
					m.Calls[i].Function.Arguments = string(compact)
				}
			}
		}
	}
	messages, err := trimNativeHistory(messages, limit)
	if err != nil {
		return nil, err
	}
	return json.Marshal(messages)
}

// Evict whole assistant-call/tool-result groups to keep call IDs paired.
func trimNativeHistory(messages []nativeMessage, limit int) ([]nativeMessage, error) {
	firstExchange := 0
	for firstExchange < len(messages) && messages[firstExchange].Role != "assistant" {
		firstExchange++
	}
	if firstExchange == len(messages) {
		return messages, nil
	}
	for {
		total := 0
		for _, m := range messages {
			total += len(m.Content) + len(m.Role) + len(m.CallID)
			for _, c := range m.Calls {
				total += len(c.ID) + len(c.Function.Name) + len(c.Function.Arguments)
			}
		}
		if total <= limit {
			return messages, nil
		}
		next := firstExchange + 1
		for next < len(messages) && messages[next].Role == "tool" {
			next++
		}
		if next < len(messages) {
			messages = append(messages[:firstExchange], messages[next:]...)
			continue
		}

		// The remaining exchange may contain several large tool observations.
		// Keep every result paired with its call while shrinking their text.
		const marker = "\n[truncated]"
		firstResult := firstExchange + 1
		resultCount := len(messages) - firstResult
		available := limit - total
		for _, m := range messages[firstResult:] {
			available += len(m.Content)
		}
		if resultCount <= 0 || available < resultCount*len(marker) {
			return nil, ErrStepLimit
		}
		share := available / resultCount
		for i := firstResult; i < len(messages); i++ {
			value := messages[i].Content
			if len(value) > share {
				messages[i].Content = truncateUTF8(value, share-len(marker)) + marker
			}
		}
		return messages, nil
	}
}
