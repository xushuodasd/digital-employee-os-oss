package dialogofficial

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
)

// DialogRun selects one wire protocol for the lifetime of an ordinary dialog.
// Exactly one completion is set. Both transports preserve the model and the
// existing run/step idempotency key across catalog changes.
type DialogRun struct {
	ModelID                 string
	ContextTokens           int
	MaxOutputTokens         int
	Native                  ToolRunCompletion
	Legacy                  RunCompletion
	DescribeReferenceImages ImageDescription
}

type modelRoute interface {
	discover(context.Context, string, string, string) ([]catalogModel, error)
	invokeToolTurn(context.Context, string, string, string, string, string, toolInvocationInput) (ToolTurn, error)
	invokeImageDescription(context.Context, string, string, string, string, string, imageDescriptionInput) (string, error)
	complete(context.Context, string, string, string, int, []Message, *runModel) (string, error)
}

func (c *Client) ForDialogRun(ctx context.Context, orgID, ownerID, runID string) (DialogRun, error) {
	if c == nil {
		return DialogRun{}, newError(CodeInvalidConfig, "the official dialog client is not configured")
	}
	dialogClient := *c
	dialogClient.requireCompleteAction = true
	return forDialogRun(ctx, &dialogClient, orgID, ownerID, runID, c.configuredModel)
}

func (c *PublicClient) ForDialogRun(ctx context.Context, orgID, ownerID, runID string) (DialogRun, error) {
	if c == nil {
		return DialogRun{}, newError(CodeInvalidConfig, "the official dialog client is not configured")
	}
	return forDialogRun(ctx, c, orgID, ownerID, runID, c.configuredModel)
}

func discoverRunModel(ctx context.Context, route modelRoute, orgID, ownerID, runID, configured string) (catalogModel, error) {
	if ctx == nil {
		return catalogModel{}, newError(CodeInvalidInput, "a context is required")
	}
	if err := ctx.Err(); err != nil {
		return catalogModel{}, err
	}
	if err := validateRunInput(orgID, ownerID, runID, 1); err != nil {
		return catalogModel{}, err
	}
	catalog, err := route.discover(ctx, orgID, ownerID, newTraceID())
	if err != nil {
		return catalogModel{}, err
	}
	return selectModel(catalog, configured)
}

func forDialogRun(ctx context.Context, route modelRoute, orgID, ownerID, runID, configured string) (DialogRun, error) {
	model, err := discoverRunModel(ctx, route, orgID, ownerID, runID, configured)
	if err != nil {
		return DialogRun{}, err
	}
	run := DialogRun{
		ModelID:                 model.ID,
		DescribeReferenceImages: pinImageDescription(route, orgID, ownerID, runID, model),
	}
	if !slices.Contains(model.Capabilities, "tools") {
		selected := runModel(model.ID)
		run.Legacy = func(ctx context.Context, step int, messages []Message) (string, error) {
			return route.complete(ctx, orgID, ownerID, runID, step, messages, &selected)
		}
		return run, nil
	}

	toolRun := pinToolRun(route, orgID, ownerID, runID, model)
	run.ContextTokens = toolRun.ContextTokens
	run.MaxOutputTokens = toolRun.MaxOutputTokens
	run.Native = func(ctx context.Context, step int, messages, tools json.RawMessage) (ToolTurn, error) {
		turn, err := toolRun.Complete(ctx, step, messages, tools)
		if err != nil {
			return ToolTurn{}, err
		}
		switch turn.Finish {
		case "length":
			return ToolTurn{}, newError(CodeOutputTokenLimit, "the official tool response reached its output token limit")
		case "stop", "", "tool_calls":
		default:
			return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response did not finish normally")
		}
		if turn.Finish == "stop" && len(turn.ToolCalls) > 0 {
			return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response has inconsistent calls and finish reason")
		}
		// Some providers leak their serialized tool syntax as ordinary assistant
		// text. It is neither a user reply nor an authenticated tool-call field.
		if strings.HasPrefix(strings.TrimSpace(turn.Text), "<｜｜DSML｜｜") {
			return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response contains tool markup in assistant text")
		}
		return turn, nil
	}
	return run, nil
}
