package dialog

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
)

type skill struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  skillParameters `json:"parameters"`
	run         func(context.Context, Action) toolOutcome
}
type skillParameters struct {
	Type                 string                       `json:"type"`
	Properties           map[string]map[string]string `json:"properties"`
	Required             []string                     `json:"required,omitempty"`
	AdditionalProperties bool                         `json:"additionalProperties"`
}
type skillSet []skill

// The skill schema is shared by the native declaration, legacy prompt and
// native argument checks. The host supplies identity, paths approved by the
// current user, and the build request; these never become model arguments.
func newSkill(name, description string, run func(context.Context, Action) toolOutcome, required []string, optional ...string) skill {
	fields := append(slices.Clone(required), optional...)
	properties := map[string]map[string]string{}
	for _, key := range fields {
		properties[key] = map[string]string{"type": "string"}
	}
	return skill{Name: name, Description: description, Parameters: skillParameters{Type: "object", Properties: properties, Required: required}, run: run}
}

func availableSkills(cfg RunnerConfig, state *workspaceToolState) skillSet {
	skills := skillSet{
		newSkill(ActionListFiles, "List one directory. Use a workspace-relative path or . for the working directory.", func(ctx context.Context, a Action) toolOutcome { return observedText(cfg.Files.List(ctx, a.Path)) }, nil, "path"),
		newSkill(ActionReadFile, "Read one UTF-8 text file by workspace-relative path.", func(ctx context.Context, a Action) toolOutcome {
			value, err := cfg.Files.Read(ctx, a.Path)
			if a.Path == state.edit.source {
				state.edit.read = err == nil && len(value) <= maxEditableBytes
				if state.edit.read {
					state.edit.digest = sha256.Sum256([]byte(value))
				}
			}
			return observedText(value, err)
		}, []string{"path"}),
		newSkill(ActionWrite, fmt.Sprintf("Create the run report at %q once; supply Markdown content.", cfg.Files.ArtifactPath()), func(ctx context.Context, a Action) toolOutcome {
			artifact, err := cfg.Files.WriteReport(ctx, a.Content)
			if err != nil {
				return observedText("", err)
			}
			return toolOutcome{content: "report created at " + artifact, artifact: artifact, ok: true}
		}, []string{"content"}),
	}
	if state.edit.source != "" {
		skills = append(skills, newSkill(ActionWriteEditedCopy, fmt.Sprintf("Read the authorized source %q first, then write a separate edited copy.", state.edit.source), func(ctx context.Context, a Action) toolOutcome { return state.edit.writeCopy(ctx, cfg, a) }, []string{"path", "content"}))
	}
	if state.program.source != "" && cfg.CheckProgram != nil {
		skills = append(skills, newSkill(ActionCheckProgram, fmt.Sprintf("Check the user-selected Python web entry point %q in an isolated Linux runtime.", state.program.source), func(ctx context.Context, a Action) toolOutcome { return state.program.check(ctx, cfg, a) }, []string{"path"}))
	}
	if cfg.ListPlansAndRuns != nil {
		skills = append(skills, newSkill(ActionListPlansAndRuns, "Read the current user's saved WebOS schedules and latest execution statuses only when requested. Use this for requests to view or manage plans and runs. Schedule changes require the user to use the WebOS management view.", func(ctx context.Context, _ Action) toolOutcome {
			summary, err := cfg.ListPlansAndRuns(ctx)
			if errors.Is(err, ErrAuthorization) {
				return toolOutcome{stop: err}
			}
			return observedText(summary, err)
		}, nil))
	}
	if cfg.SearchSources != nil {
		skills = append(skills, newSkill(ActionSearchSources, "Search administrator-approved feeds for a short topic. Supply a query, not a URL.", func(ctx context.Context, a Action) toolOutcome {
			value, err := cfg.SearchSources(ctx, a.Query)
			if errors.Is(err, ErrAuthorization) || errors.Is(err, ErrLeaseLost) || errors.Is(err, ErrPilotAdmission) {
				return toolOutcome{stop: err}
			}
			return observedText(value, err)
		}, []string{"query"}))
	}
	if state.browser.destination != "" && cfg.BrowsePage != nil {
		skills = append(skills, newSkill(ActionBrowsePage, "Read one snapshot of the page approved by the current user.", func(ctx context.Context, _ Action) toolOutcome { return state.browser.capture(ctx, cfg) }, nil))
	}
	if cfg.BuildPersonalApp != nil {
		skills = append(skills, appSkill(ActionBuildPersonalApp, "Create a new personal app only when the user asks for a new, separate app. Submit as the first and only tool call.", cfg.BuildPersonalApp))
	}
	if cfg.RevisePersonalApp != nil {
		skills = append(skills, appSkill(ActionRevisePersonalApp, "Update the personal app previously built from this chat. Use for follow-up requests to redesign, fix or extend its existing page. Submit as the first and only tool call.", cfg.RevisePersonalApp))
	}
	if cfg.ManagePersonalApp != nil {
		description := "Open an installed WebOS personal app by its name from the current user's request. Set operation=open and name to the app title (omit possessives like 我的). This searches the user's published apps across chats. Submit as the first and only tool call."
		if cfg.RevisePersonalApp != nil {
			description += " For the existing app linked to this chat, omit name to publish, open its published release, publish_and_open, or preview its candidate."
		}
		description += " For explicit requests to delete or uninstall a personal app, set operation=request_delete and name to the full app title. This only presents a confirmation for the owner; never claim deletion. Omit name only for an explicitly referenced app built in this chat. If a version was explicitly requested, supply its decimal digits in version."
		skills = append(skills, newSkill(ActionManagePersonalApp, description, func(ctx context.Context, a Action) toolOutcome {
			if a.AppName == "" && cfg.RevisePersonalApp == nil {
				return toolOutcome{ok: true, content: "请告诉我应用的完整名称。"}
			}
			receipt, err := cfg.ManagePersonalApp(ctx, a.Operation, a.Version, a.AppName)
			if a.Operation == "request_delete" {
				switch {
				case errors.Is(err, dialogstore.ErrAmbiguousAppName):
					return toolOutcome{ok: true, content: "有多个同名应用。请在桌面上右键选择要删除的应用。"}
				case errors.Is(err, dialogstore.ErrNamedAppNotFound):
					return toolOutcome{ok: true, content: "找不到这个名称的个人应用。请核对完整名称。"}
				case errors.Is(err, errAppRequestUnclear):
					return toolOutcome{ok: true, content: "如需删除整个应用，请发送「删除」和应用的完整名称，然后核对确认框。"}
				}
			}
			if errors.Is(err, dialogstore.ErrAmbiguousAppName) {
				return toolOutcome{ok: true, content: "有多个已发布的应用符合这个名称。请告诉我完整名称；如果完全同名，可以在启动台中选择。"}
			}
			if errors.Is(err, dialogstore.ErrNamedAppNotFound) {
				return toolOutcome{ok: true, content: "当前工作区没有找到这个名称的已发布应用。请核对启动台中显示的应用名称。"}
			}
			if err != nil {
				return toolOutcome{stop: err}
			}
			return managementResult(a, receipt)
		}, []string{"operation"}, "version", "name"))
	}
	return skills
}

func isAppSubmission(name string) bool {
	return name == ActionBuildPersonalApp || name == ActionRevisePersonalApp
}

func appSkill(name, description string, submit appSubmission) skill {
	return newSkill(name, description, func(ctx context.Context, _ Action) toolOutcome {
		receipt, err := submit(ctx)
		if err != nil {
			return toolOutcome{stop: err}
		}
		return toolOutcome{content: receipt, ok: true}
	}, nil)
}

func observedText(value string, err error) toolOutcome {
	if err != nil {
		return toolOutcome{content: "error: " + err.Error()}
	}
	return toolOutcome{content: value, ok: true}
}

func (s skill) execute(ctx context.Context, action Action) toolOutcome {
	if action.argErr != nil {
		return observedText("", action.argErr)
	}
	return s.run(ctx, action)
}

func (skills skillSet) withoutBuild() skillSet {
	return slices.DeleteFunc(skills, func(s skill) bool { return isAppSubmission(s.Name) || s.Name == ActionManagePersonalApp })
}

func (skills skillSet) byName(name string) (skill, bool) {
	for _, s := range skills {
		if s.Name == name {
			return s, true
		}
	}
	return skill{}, false
}

func (s skill) action(args string) (Action, error) {
	if s.Name == ActionManagePersonalApp {
		return managementAction([]byte(args))
	}
	var fields map[string]*string
	if len(args) > maxActionBytes || json.Unmarshal([]byte(args), &fields) != nil || fields == nil {
		return Action{}, actionRejection("invalid_arguments")
	}
	for key, value := range fields {
		if _, ok := s.Parameters.Properties[key]; !ok || value == nil {
			return Action{}, actionRejection("invalid_arguments")
		}
	}
	for _, key := range s.Parameters.Required {
		if _, ok := fields[key]; !ok {
			return Action{}, actionRejection("missing_argument")
		}
	}
	body := actionFields{Action: s.Name, Content: fields["content"]}
	if path := fields["path"]; path != nil {
		body.Path = *path
	}
	if query := fields["query"]; query != nil {
		body.Query = *query
	}
	return validateAction(body)
}

// A standalone format is missing an operation. Answer without reading or
// creating files. A response to a preceding format question remains a normal
// conversational follow-up.
func formatClarification(history []Message) string {
	var current, preceding string
	for i := len(history) - 1; i >= 0; i-- {
		m := history[i]
		if m.Tool != "" || strings.TrimSpace(m.Content) == "" {
			continue
		}
		if current == "" {
			if m.Role == "user" {
				current = strings.TrimSpace(m.Content)
			}
			continue
		}
		if m.Role == "assistant" {
			preceding = strings.ToLower(m.Content)
		}
		break
	}
	format := strings.TrimPrefix(strings.ToLower(current), ".")
	switch format {
	case "md", "markdown", "txt", "pdf", "csv", "json", "xlsx", "docx":
	default:
		return ""
	}
	if strings.ContainsAny(preceding, "?？") && (strings.Contains(preceding, "格式") || strings.Contains(preceding, "format")) {
		return ""
	}
	if format == "md" || format == "markdown" {
		format = "Markdown"
	}
	return fmt.Sprintf("你想查找 %s 文件、读取某个已有文件，还是新建一个？", format)
}
