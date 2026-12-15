// Package employee 执行数字员工与桌面任务的一次运行：调用 AI 网关、自动执行低危
// 只读工具，并把输出、用量、成本与工具轨迹交给调用方落库。
//
// Executor 只负责「模型 + 工具」循环，不直接写数据库。员工运行与桌面任务复用同一
// 执行器，区别只在于结果写入 employee_runs 还是 desktop_tasks。
package employee

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

const (
	// maxToolRounds 控制一次自动运行最多执行两轮工具，避免无人值守时无限调用。
	maxToolRounds   = 2
	gatewayTimeout  = 120 * time.Second
	resultTextLimit = 32 << 10
)

// ToolSpec 是暴露给模型的工具定义（OpenAI tools 结构）。
type ToolSpec struct {
	Name        string
	Description string
	Parameters  map[string]any
}

// Toolbox 提供运行可用的工具集合与执行能力。
// 实现方必须只返回低危只读工具，并按白名单过滤。
type Toolbox interface {
	Specs(allowed []string) []ToolSpec
	Run(ctx context.Context, orgID, userID, tool string, args json.RawMessage) (json.RawMessage, error)
}

// ExecutionInput 是一次执行的完整输入。SystemPrompt 与 Instruction 由调用方
// 从员工配置或桌面任务中提取，Executor 不感知配置来源。
type ExecutionInput struct {
	OrgID        string
	UserID       string
	Model        string
	SystemPrompt string
	Instruction  string
	Input        string
	Tools        []string
	TraceID      string
}

// Executor 是无状态的模型执行器，可被手动运行、调度器与桌面任务共用。
type Executor struct {
	gatewayURL string
	client     *http.Client
	toolbox    Toolbox
}

func NewExecutor(gatewayURL string, toolbox Toolbox) *Executor {
	return &Executor{
		gatewayURL: strings.TrimRight(gatewayURL, "/"),
		client:     &http.Client{Timeout: gatewayTimeout},
		toolbox:    toolbox,
	}
}

// Run 执行一次模型循环并返回结果。执行失败（网关错误、模型空输出）会体现在
// result.Status / ErrorMessage 中，不会返回 error；工具失败只记录在 steps。
func (e *Executor) Run(ctx context.Context, token string, input ExecutionInput) domain.EmployeeRunResult {
	userInput := strings.TrimSpace(input.Input)
	if userInput == "" {
		userInput = strings.TrimSpace(input.Instruction)
	}
	if userInput == "" {
		return domain.EmployeeRunResult{
			Status:       domain.RunFailed,
			ErrorMessage: "任务内容为空",
			Steps:        []domain.EmployeeRunStep{},
			TraceID:      input.TraceID,
		}
	}

	var specs []ToolSpec
	if e.toolbox != nil {
		specs = e.toolbox.Specs(input.Tools)
	}
	available := make(map[string]bool, len(specs))
	for _, spec := range specs {
		available[spec.Name] = true
	}

	messages := []chatMessage{
		{Role: "system", Content: buildSystemPrompt(input.SystemPrompt)},
		{Role: "user", Content: userInput},
	}
	steps := make([]domain.EmployeeRunStep, 0)
	var content strings.Builder
	var promptTokens, completionTokens int
	var costMicros int64
	traceID := input.TraceID

	for round := 0; round <= maxToolRounds; round++ {
		result, failure := e.chat(ctx, token, input.Model, messages, specs)
		if failure != nil {
			var gatewayErr *gatewayTaskError
			code := ""
			if errors.As(failure, &gatewayErr) {
				code = gatewayErr.code
			}
			return domain.EmployeeRunResult{
				Status:       domain.RunFailed,
				ErrorMessage: failure.Error(),
				ErrorCode:    code,
				Steps:        steps,
				TraceID:      traceID,
			}
		}
		promptTokens += result.promptTokens
		completionTokens += result.completionTokens
		costMicros += result.costMicros
		if result.traceID != "" {
			traceID = result.traceID
		}
		content.WriteString(result.content)

		calls := normalizeToolCalls(result.toolCalls)
		if len(calls) == 0 || round == maxToolRounds {
			if len(calls) > 0 {
				steps = append(steps, domain.EmployeeRunStep{
					At: time.Now().UTC(), Kind: "note", Status: "skipped",
					Detail: "达到工具调用轮次上限，剩余工具未执行",
				})
			}
			break
		}
		messages = append(messages, chatMessage{
			Role: "assistant", Content: result.content, ToolCalls: calls,
		})
		pausedForConfirmation := false
		for _, call := range calls {
			toolContent, step := e.runTool(ctx, input, available, call)
			steps = append(steps, step)
			if step.RequiresConfirmation {
				pausedForConfirmation = true
				break
			}
			messages = append(messages, chatMessage{
				Role: "tool", ToolCallID: call.ID, Content: toolContent,
			})
		}
		if pausedForConfirmation {
			output := strings.TrimSpace(content.String())
			if len(output) > resultTextLimit {
				output = output[:resultTextLimit]
			}
			if output == "" {
				output = "等待人工确认高风险操作后再继续"
			}
			return domain.EmployeeRunResult{
				Status:           domain.RunAwaitingConfirmation,
				Output:           output,
				PromptTokens:     promptTokens,
				CompletionTokens: completionTokens,
				CostMicros:       costMicros,
				Steps:            steps,
				TraceID:          traceID,
			}
		}
	}

	output := strings.TrimSpace(content.String())
	if len(output) > resultTextLimit {
		output = output[:resultTextLimit]
	}
	status := domain.RunSucceeded
	errorMessage := ""
	if output == "" {
		status = domain.RunFailed
		errorMessage = "模型未返回可用内容"
	}
	return domain.EmployeeRunResult{
		Status:           status,
		Output:           output,
		ErrorMessage:     errorMessage,
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
		CostMicros:       costMicros,
		Steps:            steps,
		TraceID:          traceID,
	}
}

func (e *Executor) runTool(
	ctx context.Context,
	input ExecutionInput,
	available map[string]bool,
	call chatToolCall,
) (string, domain.EmployeeRunStep) {
	now := time.Now().UTC()
	if !available[call.Function.Name] {
		requiresConfirmation := false
		if policy, ok := e.toolbox.(interface{ RequiresConfirmation(string) bool }); ok {
			requiresConfirmation = policy.RequiresConfirmation(call.Function.Name)
		}
		detail := fmt.Sprintf("工具 %s 未授权或需要人工确认，自动运行已跳过", call.Function.Name)
		if requiresConfirmation {
			detail = fmt.Sprintf("工具 %s 需要人工确认后才能继续", call.Function.Name)
		}
		raw, _ := json.Marshal(map[string]string{"error": detail})
		status := "skipped"
		if requiresConfirmation {
			status = domain.RunAwaitingConfirmation
		}
		return string(raw), domain.EmployeeRunStep{
			At: now, Kind: "tool", Tool: call.Function.Name, Status: status, Detail: detail,
			RequiresConfirmation: requiresConfirmation,
		}
	}
	args := json.RawMessage(call.Function.Arguments)
	if len(args) == 0 || string(args) == "null" || !json.Valid(args) {
		args = json.RawMessage(`{}`)
	}
	result, err := e.toolbox.Run(ctx, input.OrgID, input.UserID, call.Function.Name, args)
	if err != nil {
		detail := err.Error()
		raw, _ := json.Marshal(map[string]string{"error": detail})
		return string(raw), domain.EmployeeRunStep{
			At: now, Kind: "tool", Tool: call.Function.Name, Status: "failed", Detail: detail,
		}
	}
	return string(result), domain.EmployeeRunStep{
		At: now, Kind: "tool", Tool: call.Function.Name, Status: "executed",
		Detail: summarizeToolResult(result),
	}
}

func summarizeToolResult(raw json.RawMessage) string {
	var payload struct {
		Count int `json:"count"`
	}
	if err := json.Unmarshal(raw, &payload); err == nil && payload.Count > 0 {
		return fmt.Sprintf("返回 %d 条结果", payload.Count)
	}
	if len(raw) > 120 {
		return string(raw[:120]) + "…"
	}
	return string(raw)
}

func buildSystemPrompt(systemPrompt string) string {
	base := strings.TrimSpace(systemPrompt)
	if base == "" {
		base = "你是 DEOS 数字员工，请用中文完成分配的工作。"
	}
	return base + "\n\n运行约束：你正在无人值守的自动运行中，只能使用低危只读工具；" +
		"需要人工确认的高风险操作必须跳过并在结论里说明。请直接输出本次工作的结果，不要反问澄清。"
}

type chatMessage struct {
	Role       string         `json:"role"`
	Content    string         `json:"content"`
	ToolCalls  []chatToolCall `json:"tool_calls,omitempty"`
	ToolCallID string         `json:"tool_call_id,omitempty"`
}

type chatTool struct {
	Type     string           `json:"type"`
	Function chatToolFunction `json:"function"`
}

type chatToolFunction struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters"`
}

type chatToolCall struct {
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name,omitempty"`
		Arguments string `json:"arguments,omitempty"`
	} `json:"function"`
}

type chatPayload struct {
	Model    string        `json:"model"`
	Messages []chatMessage `json:"messages"`
	Tools    []chatTool    `json:"tools,omitempty"`
}

type chatUsage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
}

type chatMeta struct {
	TraceID    string    `json:"trace_id"`
	CostMicros int64     `json:"cost_micros"`
	Usage      chatUsage `json:"usage"`
}

type chatAPIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type chatResponse struct {
	Choices []struct {
		Message chatMessage `json:"message"`
	} `json:"choices"`
	Usage chatUsage     `json:"usage"`
	Deos  *chatMeta     `json:"deos"`
	Error *chatAPIError `json:"error"`
}

type chatResult struct {
	content          string
	toolCalls        []chatToolCall
	promptTokens     int
	completionTokens int
	costMicros       int64
	traceID          string
}

type gatewayTaskError struct {
	code    string
	message string
}

func (e *gatewayTaskError) Error() string { return e.message }

func (e *Executor) chat(
	ctx context.Context,
	token, model string,
	messages []chatMessage,
	specs []ToolSpec,
) (chatResult, error) {
	payload := chatPayload{Model: model, Messages: messages}
	if len(specs) > 0 {
		payload.Tools = make([]chatTool, 0, len(specs))
		for _, spec := range specs {
			payload.Tools = append(payload.Tools, chatTool{
				Type: "function",
				Function: chatToolFunction{
					Name:        spec.Name,
					Description: spec.Description,
					Parameters:  spec.Parameters,
				},
			})
		}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return chatResult{}, fmt.Errorf("编码请求失败")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.gatewayURL+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return chatResult{}, fmt.Errorf("构建网关请求失败")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := e.client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
			return chatResult{}, fmt.Errorf("AI 网关超时，请稍后重试")
		}
		return chatResult{}, fmt.Errorf("无法连接 AI 网关，请确认服务已启动")
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		var payloadErr struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payloadErr)
		message := payloadErr.Message
		if message == "" {
			message = fmt.Sprintf("AI 网关返回 %d", resp.StatusCode)
		}
		switch strings.ToLower(payloadErr.Code) {
		case "insufficient_balance":
			return chatResult{}, &gatewayTaskError{code: "insufficient_balance", message: "钱包余额不足：" + message}
		case "budget_exceeded":
			return chatResult{}, &gatewayTaskError{code: "budget_exceeded", message: "预算已用尽：" + message}
		case "pilot_required":
			return chatResult{}, &gatewayTaskError{code: "pilot_required", message: "请先开通七曜内测资格"}
		case "pilot_expired":
			return chatResult{}, &gatewayTaskError{code: "pilot_expired", message: "七曜内测资格已到期"}
		}
		return chatResult{}, fmt.Errorf("AI 网关请求失败：%s", message)
	}

	var decoded chatResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&decoded); err != nil {
		return chatResult{}, fmt.Errorf("解析网关响应失败")
	}
	if decoded.Error != nil {
		return chatResult{}, fmt.Errorf("模型返回错误：%s", decoded.Error.Message)
	}
	result := chatResult{
		promptTokens:     decoded.Usage.PromptTokens,
		completionTokens: decoded.Usage.CompletionTokens,
	}
	if decoded.Deos != nil {
		result.traceID = decoded.Deos.TraceID
		result.costMicros = decoded.Deos.CostMicros
		if decoded.Deos.Usage.TotalTokens > 0 {
			result.promptTokens = decoded.Deos.Usage.PromptTokens
			result.completionTokens = decoded.Deos.Usage.CompletionTokens
		}
	}
	if len(decoded.Choices) > 0 {
		result.content = decoded.Choices[0].Message.Content
		result.toolCalls = decoded.Choices[0].Message.ToolCalls
	}
	return result, nil
}

func normalizeToolCalls(calls []chatToolCall) []chatToolCall {
	result := make([]chatToolCall, 0, len(calls))
	for _, call := range calls {
		if strings.TrimSpace(call.Function.Name) == "" {
			continue
		}
		if call.Type == "" {
			call.Type = "function"
		}
		if call.ID == "" {
			call.ID = "call_" + uuid.NewString()
		}
		result = append(result, call)
	}
	return result
}
