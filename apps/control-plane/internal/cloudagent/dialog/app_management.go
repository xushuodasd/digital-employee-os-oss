package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/store"
)

type personalAppManager interface {
	ManagePersonalAppFromDialog(context.Context, Job, string, int, string) (string, error)
}

var (
	errAppRequestUnclear     = errors.New("app operation not authorized by the current message")
	errAppVersionUnavailable = errors.New("requested app version is unavailable")
)

func managementAction(args []byte) (Action, error) {
	action := Action{Kind: ActionManagePersonalApp}
	var fields map[string]string
	if len(args) > maxActionBytes || json.Unmarshal(args, &fields) != nil {
		return Action{}, actionRejection("invalid_arguments")
	}
	for key := range fields {
		if key != "operation" && key != "version" && key != "name" {
			return Action{}, actionRejection("invalid_arguments")
		}
	}
	action.Operation = fields["operation"]
	switch action.Operation {
	case "publish", "open", "publish_and_open", "preview", "request_delete":
	default:
		return Action{}, actionRejection("invalid_app_operation")
	}
	if raw, ok := fields["name"]; ok {
		action.AppName = strings.TrimSpace(raw)
		if (action.Operation != "open" && action.Operation != "request_delete") || action.AppName == "" || utf8.RuneCountInString(action.AppName) > 80 || strings.ContainsFunc(action.AppName, unicode.IsControl) {
			return Action{}, actionRejection("invalid_app_name")
		}
	}
	if raw, ok := fields["version"]; ok {
		if action.Operation == "request_delete" {
			return Action{}, actionRejection("invalid_app_version")
		}
		version, err := strconv.ParseInt(raw, 10, 32)
		if err != nil || version < 1 || strconv.FormatInt(version, 10) != raw {
			return Action{}, actionRejection("invalid_app_version")
		}
		action.Version = int(version)
	}
	return action, nil
}

// Restrict the decision to the current user turn. The model selects the operation;
// earlier requests, tool output and quoted examples cannot authorize a release.
func (w *Worker) appManagementForRun(job Job, history []Message) func(context.Context, string, int, string) (string, error) {
	manager, ok := w.store.(personalAppManager)
	if !ok {
		return nil
	}
	var request string
	for _, m := range history {
		if m.Role == "user" && m.Tool == "" && m.RunID == job.RunID {
			request = m.Content
		}
	}
	return func(ctx context.Context, operation string, version int, name string) (string, error) {
		// The model may identify a title mentioned in this turn, never one
		// borrowed from an earlier message or a workspace observation.
		if name != "" && ((operation != "open" && operation != "request_delete") || !strings.Contains(strings.ToLower(request), strings.ToLower(name))) {
			return "", errAppRequestUnclear
		}
		requested, err := requestedManagementVersion(request, operation, version, name)
		if err != nil {
			return "", err
		}
		if _, _, err := w.authorize(ctx, job); err != nil {
			return "", err
		}
		ctx, cancel := context.WithTimeout(ctx, storeCallTimeout)
		defer cancel()
		receipt, err := manager.ManagePersonalAppFromDialog(ctx, job, operation, requested, name)
		switch {
		case err == nil:
			return receipt, nil
		case errors.Is(err, dialogstore.ErrAmbiguousAppName), errors.Is(err, dialogstore.ErrNamedAppNotFound):
			return "", err
		case errors.Is(err, store.ErrVersionConflict), errors.Is(err, store.ErrNotFound):
			return "", errAppVersionUnavailable
		default:
			return "", appQueueError(err)
		}
	}
}

const (
	// Accept a direct imperative clause in Chinese or English. Scope negation to
	// the operation, so "不要预览，直接发布" and "发布，但不要打开" stay distinct.
	intentPrefix = "(?i)(?:^|[，,。；;！!\\n])\\s*(?:(?:请你?|帮我|麻烦|直接|现在|先|再|然后|并|顺便|就|马上|正式|立即|给我)\\s*)*"
	releaseVerb  = "(?:发布|上架|上线|添加到\\s*(?:WebOS\\s*的)?\\s*我的应用)"
	openVerb     = "(?:打开|启动|运行|开启)"
	denyPrefix   = "(?i)(?:暂缓|无需|不能|不用|不要|请勿|别|禁止|取消|不想|不必|勿|不|\\bnever\\b|\\bnot\\b|\\bdon't\\b)\\s*(?:再|立即|直接|自动|正式|给我|先)?\\s*"
)

var (
	quotedAppText     = regexp.MustCompile("(?s)```.*?```|`[^`]*`|「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|\"[^\"]*\"|'[^']*'")
	appVersionMention = regexp.MustCompile("(?i)(?:v(?:ersion)?\\s*|版本\\s*)([0-9]+)|第\\s*([0-9]+|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\\s*版")
	publishImperative = regexp.MustCompile(intentPrefix + "(?:(?:把|将)[^，,。；;！？!?\\n]{1,55}?)?" + releaseVerb + "(?:\\s*$|\\s*[，,。；;！!]|\\s*(?:到|至|为|并|再|然后|后|它|这|该|当前|刚|最新|新版|应用|作品集|v[0-9]|第|版本))|" + intentPrefix + "(?:please\\s+)?(?:publish|release|deploy)\\b")
	denyPublication   = regexp.MustCompile(denyPrefix + "(?:" + releaseVerb + "|publish|release|deploy)")
	denyOpen          = regexp.MustCompile(denyPrefix + "(?:" + openVerb + "|open|launch)")
	denyPreview       = regexp.MustCompile(denyPrefix + "(?:预览|preview)")
	openIntent        = regexp.MustCompile("(?i)" + openVerb + "|\\b(?:open|launch|show)\\b")
	previewIntent     = regexp.MustCompile("(?i)预览|\\bpreview\\b")
	explaining        = regexp.MustCompile("(?i)如何|怎么|是否|如果|假如|等我|例如|翻译|解释|教程|\\b(?:if|unless|how|explain|example|translate)\\b|[?？]")
)

// The application label (including quoted labels) must itself be the object
// of a direct whole-app removal request in the current turn. Removing a record,
// removing a shortcut, quoted examples, and an explicit version are distinct.
func requestedManagementVersion(message, operation string, version int, name string) (int, error) {
	if operation != "request_delete" {
		return requestedAppVersion(message, operation, version)
	}
	target := "(?:这个应用|这个程序|这个app|刚做的应用|这个作品集|它|this app|it)"
	if name != "" {
		title := regexp.QuoteMeta(name)
		label := "(?:" + title + "|「" + title + "」|『" + title + "』|“" + title + "”|《" + title + "》|\\\"" + title + "\\\"|'" + title + "')"
		target = "(?:我的\\s*|(?:my|the)\\s+)?(?:(?:应用|app)\\s*)?" + label + "(?:\\s*(?:这个应用|这个app|应用|app))?"
	}
	verb := "(?:删除|删掉|删了|卸载|delete\\s+|uninstall\\s+)"
	direct := "(?i)^\\s*(?:(?:请你?|帮我|我想|我要|麻烦|直接|现在|给我|please\\s+)\\s*)*(?:" + verb + "\\s*" + target + "|(?:把|将)\\s*" + target + "\\s*" + verb + ")(?:吧|一下)?[。.!！\\s]*$"
	if version != 0 || !regexp.MustCompile(direct).MatchString(message) {
		return 0, errAppRequestUnclear
	}
	return 0, nil
}

func requestedAppVersion(message, operation string, proposed int) (int, error) {
	// Quoted labels and version numbers still identify a target. Quoted
	// instructions, e.g. a proposed button caption, never grant permission.
	request := strings.TrimSpace(quotedAppText.ReplaceAllStringFunc(message, func(s string) string {
		label := strings.Trim(s, "`「」『』“”‘’\"'")
		if label == "我的应用" || (label != "" && appVersionMention.FindString(label) == label) {
			return label
		}
		return " "
	}))
	if request == "" || explaining.MatchString(request) {
		return 0, errAppRequestUnclear
	}
	switch operation {
	case "publish", "publish_and_open":
		if !publishImperative.MatchString(request) || denyPublication.MatchString(request) {
			return 0, errAppRequestUnclear
		}
	case "preview":
		if !previewIntent.MatchString(request) || denyPreview.MatchString(request) {
			return 0, errAppRequestUnclear
		}
	case "open":
	default:
		return 0, errAppRequestUnclear
	}
	if operation == "open" || operation == "publish_and_open" {
		if !openIntent.MatchString(request) || denyOpen.MatchString(request) ||
			(previewIntent.MatchString(request) && !denyPreview.MatchString(request)) {
			return 0, errAppRequestUnclear
		}
	}

	named := 0
	for _, m := range appVersionMention.FindAllStringSubmatch(request, -1) {
		token := m[1] + m[2]
		v := appVersionNumber(token)
		if v < 1 || (named != 0 && named != v) {
			return 0, errAppRequestUnclear
		}
		named = v
	}
	if named == 0 && (strings.Contains(request, "上一版") || strings.Contains(request, "旧版") || strings.Contains(strings.ToLower(request), "previous version")) {
		return 0, errAppRequestUnclear
	}
	if proposed != 0 && proposed != named {
		return 0, errAppRequestUnclear
	}
	return named, nil
}

func appVersionNumber(raw string) int {
	if number, err := strconv.ParseInt(raw, 10, 32); err == nil {
		return int(number)
	}
	digits := map[string]int{"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
	tens, units, ok := strings.Cut(raw, "十")
	if !ok {
		return digits[raw]
	}
	if tens == "" {
		tens = "一"
	}
	return digits[tens]*10 + digits[units]
}

func appResult(a Action, out toolOutcome) (string, bool) {
	if !out.ok {
		return "", false
	}
	if isAppSubmission(a.Kind) {
		return buildSubmittedText, true
	}
	if a.Kind != ActionManagePersonalApp {
		return "", false
	}
	return out.content, true
}

func managementResult(action Action, raw string) toolOutcome {
	var receipt struct {
		Operation     string
		AppID         string
		Title         string
		VersionNumber int
	}
	if json.Unmarshal([]byte(raw), &receipt) != nil || receipt.Operation != action.Operation {
		return toolOutcome{stop: ErrPersistence}
	}
	if action.Operation == "request_delete" {
		if receipt.AppID == "" || receipt.Title == "" {
			return toolOutcome{stop: ErrPersistence}
		}
		return toolOutcome{ok: true, content: fmt.Sprintf("请核对「%s」的应用名称和数据范围，再确认删除。", receipt.Title)}
	}
	if receipt.VersionNumber < 1 || (action.Version != 0 && receipt.VersionNumber != action.Version) {
		return toolOutcome{stop: ErrPersistence}
	}
	var text string
	switch action.Operation {
	case "publish":
		text = "v%d 已发布到「我的应用」。"
	case "publish_and_open":
		text = "v%d 已发布到「我的应用」，已请求打开正式版。"
	case "open":
		text = "已请求在桌面打开正式版 v%d。"
	case "preview":
		text = "已请求预览 v%d。"
	}
	return toolOutcome{ok: true, content: fmt.Sprintf(text, receipt.VersionNumber)}
}
