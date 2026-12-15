package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

// Copilot 工具风险等级。低危只读工具自动执行；高危写操作必须由用户确认。
const (
	toolRiskLow  = "low"
	toolRiskHigh = "high"
)

const copilotToolResultLimit = 16 << 10

// copilotToolSpec 是工具注册表的一项。注册表同时决定：
//   - 暴露给模型哪些工具（按当前用户角色过滤）
//   - 该工具是否需要用户确认（Risk）
//   - 执行时调用哪个 store 方法（Name 分发）
type copilotToolSpec struct {
	Name        string
	Label       string
	Description string
	Risk        string
	Roles       []string
	Parameters  map[string]any
}

var copilotToolSpecs = []copilotToolSpec{
	{
		Name:        "bids.search",
		Label:       "检索标讯",
		Description: "按关键词检索组织可见的招投标公告，返回标题、采购方、预算与截止时间。只读操作。",
		Risk:        toolRiskLow,
		Roles:       []string{"owner", "admin", "viewer"},
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"keyword": map[string]any{"type": "string", "description": "匹配标题、采购方、地区或摘要的关键词"},
				"limit":   map[string]any{"type": "integer", "minimum": 1, "maximum": 20, "description": "返回条数，默认 5"},
			},
		},
	},
	{
		Name:        "approvals.list",
		Label:       "查看审批",
		Description: "列出最近的审批单及其状态，用于回答审批进度问题。只读操作。",
		Risk:        toolRiskLow,
		Roles:       []string{"owner", "admin", "viewer"},
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 20, "description": "返回条数，默认 5"},
			},
		},
	},
	{
		Name:        "bids.follow",
		Label:       "关注标讯",
		Description: "把一条标讯加入关注列表或标记忽略。写操作，执行前必须经用户确认。",
		Risk:        toolRiskHigh,
		Roles:       []string{"owner", "admin", "viewer"},
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"bidId":  map[string]any{"type": "string", "description": "标讯 ID"},
				"status": map[string]any{"type": "string", "enum": []string{"following", "ignored"}},
				"note":   map[string]any{"type": "string", "description": "备注，最多 500 字"},
			},
			"required": []string{"bidId"},
		},
	},
	{
		Name:        "approvals.create",
		Label:       "发起审批",
		Description: "创建并提交一条审批单。高风险写操作，必须经用户确认；默认提交给组织的管理员。",
		Risk:        toolRiskHigh,
		Roles:       []string{"owner", "admin", "viewer"},
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"title":   map[string]any{"type": "string", "description": "审批标题，1-200 字"},
				"kind":    map[string]any{"type": "string", "description": "审批类型，默认 general"},
				"summary": map[string]any{"type": "string", "description": "审批说明，最多 2000 字"},
				"submit":  map[string]any{"type": "boolean", "description": "是否立即提交，默认 true"},
				"approverIds": map[string]any{
					"type": "array", "items": map[string]any{"type": "string"},
					"description": "指定审批人用户 ID；留空时自动选择管理员",
				},
			},
			"required": []string{"title"},
		},
	},
	{
		Name:        "decks.create",
		Label:       "生成演示稿",
		Description: "根据标题和大纲创建一份 Web PPT 演示稿。写操作，执行前必须经用户确认。",
		Risk:        toolRiskHigh,
		Roles:       []string{"owner", "admin", "viewer"},
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"title": map[string]any{"type": "string", "description": "演示稿标题，1-120 字"},
				"theme": map[string]any{"type": "string", "enum": []string{"default", "dark", "minimal"}},
				"slides": map[string]any{
					"type": "array",
					"items": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"title":   map[string]any{"type": "string"},
							"bullets": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
						},
					},
				},
			},
			"required": []string{"title"},
		},
	},
}

func copilotToolByName(name string) (copilotToolSpec, bool) {
	for _, spec := range copilotToolSpecs {
		if spec.Name == name {
			return spec, true
		}
	}
	return copilotToolSpec{}, false
}

// gatewayToolsForRoles 过滤当前角色可用的工具，并转换为 OpenAI tools 结构。
func gatewayToolsForRoles(roles []string) []gatewayTool {
	tools := make([]gatewayTool, 0, len(copilotToolSpecs))
	for _, spec := range copilotToolSpecs {
		if !rolesAllow(roles, spec.Roles) {
			continue
		}
		tools = append(tools, gatewayTool{
			Type: "function",
			Function: gatewayToolFunction{
				Name:        spec.Name,
				Description: spec.Description,
				Parameters:  spec.Parameters,
			},
		})
	}
	return tools
}

func rolesAllow(roles, allowed []string) bool {
	for _, role := range roles {
		for _, candidate := range allowed {
			if role == candidate {
				return true
			}
		}
	}
	return false
}

type bidsSearchArgs struct {
	Keyword string `json:"keyword"`
	Limit   int    `json:"limit"`
}

type approvalListArgs struct {
	Limit int `json:"limit"`
}

type bidFollowArgs struct {
	BidID  string `json:"bidId"`
	Status string `json:"status"`
	Note   string `json:"note"`
}

type approvalCreateArgs struct {
	Title       string   `json:"title"`
	Kind        string   `json:"kind"`
	Summary     string   `json:"summary"`
	Submit      *bool    `json:"submit"`
	ApproverIDs []string `json:"approverIds"`
}

type deckCreateArgs struct {
	Title  string `json:"title"`
	Theme  string `json:"theme"`
	Slides []struct {
		Title   string   `json:"title"`
		Bullets []string `json:"bullets"`
	} `json:"slides"`
}

// runCopilotTool 执行一个已获准运行的工具。返回结果 JSON 与失败说明。
// 所有入参都在这里重新校验，不能信任模型生成的参数。
func (m *desktopHandlers) runCopilotTool(
	ctx context.Context,
	orgID, userID string,
	roles []string,
	tool string,
	rawArgs json.RawMessage,
) (json.RawMessage, error) {
	spec, ok := copilotToolByName(tool)
	if !ok {
		return nil, fmt.Errorf("未知工具 %q", tool)
	}
	if !rolesAllow(roles, spec.Roles) {
		return nil, fmt.Errorf("当前角色无权调用工具 %q", tool)
	}
	args := rawArgs
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage(`{}`)
	}

	switch spec.Name {
	case "bids.search":
		return m.runBidsSearch(ctx, args)
	case "approvals.list":
		return m.runApprovalsList(ctx, orgID, args)
	case "bids.follow":
		return m.runBidsFollow(ctx, orgID, args)
	case "approvals.create":
		return m.runApprovalsCreate(ctx, orgID, userID, args)
	case "decks.create":
		return m.runDeckCreate(ctx, orgID, userID, args)
	default:
		return nil, fmt.Errorf("工具 %q 尚未实现", tool)
	}
}

func (m *desktopHandlers) runBidsSearch(ctx context.Context, raw json.RawMessage) (json.RawMessage, error) {
	var args bidsSearchArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, errors.New("参数格式不正确")
	}
	keyword := strings.ToLower(strings.TrimSpace(args.Keyword))
	if len([]rune(keyword)) > 100 {
		return nil, errors.New("keyword 最多 100 字")
	}
	limit := args.Limit
	if limit <= 0 {
		limit = 5
	}
	if limit > 20 {
		limit = 20
	}

	notices, err := m.store.ListBidNotices(ctx, 200)
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, limit)
	for _, notice := range notices {
		if keyword != "" && !bidMatchesQuery(notice, keyword) {
			continue
		}
		items = append(items, map[string]any{
			"id":          notice.ID,
			"title":       notice.Title,
			"buyer":       notice.Buyer,
			"region":      notice.Region,
			"budgetYuan":  notice.BudgetYuan,
			"deadlineAt":  notice.DeadlineAt,
			"publishedAt": notice.PublishedAt,
			"url":         notice.URL,
			"summary":     notice.Summary,
		})
		if len(items) >= limit {
			break
		}
	}
	return marshalToolResult(map[string]any{
		"keyword": keyword,
		"count":   len(items),
		"items":   items,
	})
}

func (m *desktopHandlers) runApprovalsList(
	ctx context.Context,
	orgID string,
	raw json.RawMessage,
) (json.RawMessage, error) {
	var args approvalListArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, errors.New("参数格式不正确")
	}
	limit := args.Limit
	if limit <= 0 {
		limit = 5
	}
	if limit > 20 {
		limit = 20
	}
	list, err := m.store.ListApprovals(ctx, orgID, domain.ApprovalFilter{Limit: limit})
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(list.Items))
	for _, approval := range list.Items {
		items = append(items, map[string]any{
			"id":        approval.ID,
			"kind":      approval.Kind,
			"title":     approval.Title,
			"status":    approval.Status,
			"highRisk":  approval.HighRisk,
			"createdAt": approval.CreatedAt,
		})
	}
	return marshalToolResult(map[string]any{"count": len(items), "items": items})
}

func (m *desktopHandlers) runBidsFollow(
	ctx context.Context,
	orgID string,
	raw json.RawMessage,
) (json.RawMessage, error) {
	var args bidFollowArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, errors.New("参数格式不正确")
	}
	args.BidID = strings.TrimSpace(args.BidID)
	if args.BidID == "" {
		return nil, errors.New("bidId 不能为空")
	}
	if args.Status == "" {
		args.Status = "following"
	}
	if args.Status != "following" && args.Status != "ignored" {
		return nil, errors.New("status 必须是 following 或 ignored")
	}
	args.Note = strings.TrimSpace(args.Note)
	if len([]rune(args.Note)) > 500 {
		return nil, errors.New("note 最多 500 字")
	}
	follow, err := m.store.UpsertBidFollow(ctx, orgID, args.BidID, args.Status, args.Note)
	if err != nil {
		return nil, err
	}
	return marshalToolResult(follow)
}

func (m *desktopHandlers) runApprovalsCreate(
	ctx context.Context,
	orgID, userID string,
	raw json.RawMessage,
) (json.RawMessage, error) {
	var args approvalCreateArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, errors.New("参数格式不正确")
	}
	args.Title = strings.TrimSpace(args.Title)
	if args.Title == "" || len([]rune(args.Title)) > 200 {
		return nil, errors.New("title 需为 1-200 字")
	}
	args.Summary = strings.TrimSpace(args.Summary)
	if len([]rune(args.Summary)) > 2000 {
		return nil, errors.New("summary 最多 2000 字")
	}
	args.Kind = domain.NormalizeApprovalKind(args.Kind)
	if args.Kind == "" {
		args.Kind = "general"
	}
	if len(args.Kind) > 64 {
		return nil, errors.New("kind 最多 64 字")
	}

	approvers, err := m.resolveToolApprovers(ctx, orgID, userID, args.ApproverIDs)
	if err != nil {
		return nil, err
	}
	policy, err := m.store.GetApprovalPolicy(ctx, orgID, args.Kind)
	if err != nil {
		return nil, err
	}
	if err := domain.ValidateApprovalPolicyWith(
		args.Kind, "any", approvers, userID, policy,
	); err != nil {
		return nil, err
	}

	submit := true
	if args.Submit != nil {
		submit = *args.Submit
	}
	approval, err := m.store.CreateApproval(ctx, orgID, userID, "", domain.ApprovalCreate{
		Kind:      args.Kind,
		Title:     args.Title,
		Summary:   args.Summary,
		Mode:      "any",
		Approvers: approvers,
		Submit:    submit,
	})
	if err != nil {
		return nil, err
	}
	return marshalToolResult(map[string]any{
		"id":       approval.ID,
		"title":    approval.Title,
		"kind":     approval.Kind,
		"status":   approval.Status,
		"highRisk": approval.HighRisk,
	})
}

// resolveToolApprovers 仅接受组织内具有业务写入角色的成员；为空时退回管理员。
func (m *desktopHandlers) resolveToolApprovers(
	ctx context.Context,
	orgID, requesterID string,
	requested []string,
) ([]string, error) {
	users, err := m.store.ListUsers(ctx, orgID)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]domain.User, len(users))
	for _, user := range users {
		byID[user.ID] = user
	}

	result := make([]string, 0, len(requested))
	seen := make(map[string]bool)
	for _, id := range requested {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		user, ok := byID[id]
		if !ok {
			return nil, fmt.Errorf("审批人 %s 不属于当前组织", id)
		}
		if !rolesAllow(user.Roles, []string{"owner", "admin", "viewer"}) {
			return nil, fmt.Errorf("审批人 %s 缺少业务写入角色", id)
		}
		seen[id] = true
		result = append(result, id)
	}
	if len(result) > 0 {
		return result, nil
	}

	for _, user := range users {
		if user.ID == requesterID {
			continue
		}
		if rolesAllow(user.Roles, []string{"owner", "admin"}) {
			return []string{user.ID}, nil
		}
	}
	return nil, errors.New("找不到可用的审批人，请先在成员管理中配置管理员")
}

func (m *desktopHandlers) runDeckCreate(
	ctx context.Context,
	orgID, userID string,
	raw json.RawMessage,
) (json.RawMessage, error) {
	var args deckCreateArgs
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, errors.New("参数格式不正确")
	}
	args.Title = strings.TrimSpace(args.Title)
	if args.Title == "" || len([]rune(args.Title)) > 120 {
		return nil, errors.New("title 需为 1-120 字")
	}
	if args.Theme == "" {
		args.Theme = "default"
	}
	if args.Theme != "default" && args.Theme != "dark" && args.Theme != "minimal" {
		return nil, errors.New("theme 必须是 default、dark 或 minimal")
	}
	if len(args.Slides) > 100 {
		return nil, errors.New("slides 最多 100 页")
	}
	slides := make([]domain.DeckSlide, 0, len(args.Slides))
	for _, slide := range args.Slides {
		title := strings.TrimSpace(slide.Title)
		if len([]rune(title)) > 200 {
			return nil, errors.New("幻灯片标题最多 200 字")
		}
		if len(slide.Bullets) > 12 {
			return nil, errors.New("每页要点最多 12 条")
		}
		bullets := make([]string, 0, len(slide.Bullets))
		for _, bullet := range slide.Bullets {
			bullet = strings.TrimSpace(bullet)
			if bullet == "" {
				continue
			}
			if len([]rune(bullet)) > 300 {
				return nil, errors.New("单条要点最多 300 字")
			}
			bullets = append(bullets, bullet)
		}
		slides = append(slides, domain.DeckSlide{Title: title, Bullets: bullets, Layout: "content"})
	}

	deck, err := m.store.CreateDeck(ctx, orgID, userID, "", domain.DeckInput{
		Title:  args.Title,
		Theme:  args.Theme,
		Slides: slides,
	})
	if err != nil {
		return nil, err
	}
	return marshalToolResult(map[string]any{
		"id":         deck.ID,
		"title":      deck.Title,
		"theme":      deck.Theme,
		"slideCount": deck.SlideCount,
	})
}

func marshalToolResult(value any) (json.RawMessage, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if len(raw) > copilotToolResultLimit {
		raw = raw[:copilotToolResultLimit]
	}
	return raw, nil
}

// toolFailureResult 生成回填给模型的工具失败信息。
func toolFailureResult(message string) json.RawMessage {
	raw, _ := json.Marshal(map[string]any{"error": message})
	return raw
}

// storeErrorText 把 store 错误转换为面向用户的简短说明。
func storeErrorText(err error) string {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return "目标记录不存在"
	case errors.Is(err, store.ErrValidation):
		return strings.TrimPrefix(err.Error(), store.ErrValidation.Error()+": ")
	case errors.Is(err, store.ErrForbidden):
		return "当前角色无权执行该操作"
	default:
		return err.Error()
	}
}
