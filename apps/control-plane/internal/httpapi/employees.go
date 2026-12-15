package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/safe"
	"github.com/deos/control-plane/internal/schedule"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	employeeMaxNameRunes        = 40
	employeeMaxRoleRunes        = 40
	employeeMaxDescriptionRunes = 500
	employeeMaxPromptRunes      = 4000
	employeeMaxInstructionRunes = 4000
	employeeMaxTools            = 8
	employeeMaxRunInputRunes    = 4000
	employeeRunTimeout          = 3 * time.Minute
)

// employeeToolbox 把 Copilot 工具注册表中的低危只读工具暴露给自动运行。
// 自动运行没有人工确认环节，因此高危写操作永远不会下发给模型。
type employeeToolbox struct {
	handlers *Handlers
}

// RequiresConfirmation reports the registry policy for a skipped tool attempt.
func (employeeToolbox) RequiresConfirmation(name string) bool {
	spec, ok := copilotToolByName(name)
	return ok && spec.Risk == toolRiskHigh
}

func (b employeeToolbox) Specs(allowed []string) []employee.ToolSpec {
	whitelist := make(map[string]bool, len(allowed))
	for _, name := range allowed {
		whitelist[strings.TrimSpace(name)] = true
	}
	if len(whitelist) == 0 {
		return nil
	}
	specs := make([]employee.ToolSpec, 0, len(whitelist))
	for _, spec := range copilotToolSpecs {
		if spec.Risk != toolRiskLow || !whitelist[spec.Name] {
			continue
		}
		specs = append(specs, employee.ToolSpec{
			Name:        spec.Name,
			Description: spec.Description,
			Parameters:  spec.Parameters,
		})
	}
	return specs
}

func (b employeeToolbox) Run(
	ctx context.Context,
	orgID, userID, tool string,
	args json.RawMessage,
) (json.RawMessage, error) {
	spec, ok := copilotToolByName(tool)
	if !ok || spec.Risk != toolRiskLow {
		return nil, fmt.Errorf("工具 %s 不支持自动运行", tool)
	}

	// 运行可能在后台持续数分钟，执行工具前按当前租户重新读取真实账号，
	// 不能沿用创建运行时的角色快照。临时读取失败只让本次工具调用失败。
	user, err := b.handlers.store.GetUser(ctx, orgID, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, fmt.Errorf("工具 %s 的调用账号不存在", tool)
		}
		return nil, fmt.Errorf("工具 %s 无法确认调用账号: %w", tool, err)
	}
	if user.ID != userID || user.OrgID != orgID {
		return nil, fmt.Errorf("工具 %s 的调用账号不属于当前组织", tool)
	}
	if user.Status != "active" {
		return nil, fmt.Errorf("工具 %s 的调用账号已停用", tool)
	}
	permissions := domain.EffectivePermissions(user.Roles, user.Permissions)
	if !domain.HasPermission(permissions, string(domain.PermissionCopilotUse)) {
		return nil, fmt.Errorf("当前账号无权调用工具 %q", tool)
	}

	return b.handlers.runCopilotTool(
		ctx, orgID, userID, user.Roles, tool, args,
	)
}

// NewEmployeeRunner 为调度器构造员工执行器，复用与手动运行相同的工具注册表。
func NewEmployeeRunner(st store.Store, aiGatewayURL string) *employee.Runner {
	handlers := &Handlers{coreDeps: coreDeps{store: st}}
	handlers.initModules()
	return employee.NewRunner(st, aiGatewayURL, employeeToolbox{handlers: handlers})
}

func (m *employeeHandlers) newEmployeeRunner() *employee.Runner {
	return employee.NewRunner(m.store, m.aiGatewayURL, employeeToolbox{handlers: m.Handlers})
}

func (m *employeeHandlers) requireEmployeeWrite(w http.ResponseWriter, r *http.Request) bool {
	return m.requirePermission(w, r, string(domain.PermissionEmployeeManage))
}

// requireEmployeeRead 允许业务成员查看员工与运行记录，但不要求 Copilot 权限。
func (m *employeeHandlers) requireEmployeeRead(w http.ResponseWriter, r *http.Request) bool {
	return m.requirePermission(w, r, string(domain.PermissionEmployeeRead))
}

type employeeRequest struct {
	Name         string   `json:"name"`
	RoleTitle    string   `json:"roleTitle"`
	Description  string   `json:"description"`
	Model        string   `json:"model"`
	SystemPrompt string   `json:"systemPrompt"`
	Instruction  string   `json:"instruction"`
	Tools        []string `json:"tools"`
	Schedule     string   `json:"schedule"`
	Timezone     string   `json:"timezone"`
	Enabled      *bool    `json:"enabled"`
}

func (m *employeeHandlers) listEmployees(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireEmployeeRead(w, r) {
		return
	}
	items, err := m.store.ListEmployees(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *employeeHandlers) employeeSummary(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireEmployeeRead(w, r) {
		return
	}
	summary, err := m.store.EmployeeSummary(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (m *employeeHandlers) getEmployee(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireEmployeeRead(w, r) {
		return
	}
	employeeID := r.PathValue("employeeId")
	if _, err := uuid.Parse(employeeID); err != nil {
		writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.GetEmployee(r.Context(), orgID, employeeID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *employeeHandlers) createEmployee(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireEmployeeWrite(w, r) {
		return
	}
	var req employeeRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.Model, ok = m.resolveCopilotModel(w, r, req.Model)
	if !ok {
		return
	}
	input, err := normalizeEmployeeInput(req, claims.Subject)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.CreateEmployee(r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), input)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (m *employeeHandlers) updateEmployee(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireEmployeeWrite(w, r) {
		return
	}
	employeeID := r.PathValue("employeeId")
	if _, err := uuid.Parse(employeeID); err != nil {
		writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	existing, err := m.store.GetEmployee(r.Context(), orgID, employeeID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	var req employeeRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.Model, ok = m.resolveCopilotModel(w, r, req.Model)
	if !ok {
		return
	}
	input, err := normalizeEmployeeInput(req, existing.OwnerID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.UpdateEmployee(
		r.Context(), orgID, employeeID, claims.Subject, traceIDFrom(r.Context()), input,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *employeeHandlers) deleteEmployee(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireEmployeeWrite(w, r) {
		return
	}
	employeeID := r.PathValue("employeeId")
	if _, err := uuid.Parse(employeeID); err != nil {
		writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if err := m.store.DeleteEmployee(r.Context(), orgID, employeeID, claims.Subject, traceIDFrom(r.Context())); err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type employeeRunRequest struct {
	Input string `json:"input"`
}

// runEmployee 立即运行一次员工。运行在后台执行，接口先返回 202 与 queued 记录，
// 前端通过运行历史轮询结果，避免长时间占用 HTTP 连接。
func (m *employeeHandlers) runEmployee(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireEmployeeWrite(w, r) {
		return
	}
	employeeID := r.PathValue("employeeId")
	if _, err := uuid.Parse(employeeID); err != nil {
		writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.GetEmployee(r.Context(), orgID, employeeID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}

	var req employeeRunRequest
	if r.ContentLength > 0 {
		if err := decodeJSON(w, r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
			return
		}
	}
	input := strings.TrimSpace(req.Input)
	if len([]rune(input)) > employeeMaxRunInputRunes {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "input 最多 4000 字", traceIDFrom(r.Context()))
		return
	}

	runner := m.newEmployeeRunner()
	run, err := runner.Start(
		r.Context(), item, domain.RunTriggerManual, claims.Subject, input, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}

	token := rawTokenFrom(r.Context())
	traceID := traceIDFrom(r.Context())
	safe.Go(m.logger, "employee run", func() {
		ctx, cancel := context.WithTimeout(context.Background(), employeeRunTimeout)
		defer cancel()
		if _, err := runner.Execute(ctx, item, run, token); err != nil {
			m.logger.Warn("employee run failed",
				"employee_id", item.ID,
				"run_id", run.ID,
				"err", err,
				"trace_id", traceID,
			)
		}
	})

	writeJSON(w, http.StatusAccepted, run)
}

func (m *employeeHandlers) listEmployeeRuns(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireEmployeeRead(w, r) {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 50)
	if limit < 1 || limit > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 100", traceIDFrom(r.Context()))
		return
	}
	employeeID := r.PathValue("employeeId")
	if employeeID != "" {
		if _, err := uuid.Parse(employeeID); err != nil {
			writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
			return
		}
	}
	items, err := m.store.ListEmployeeRuns(r.Context(), orgID, employeeID, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *employeeHandlers) getEmployeeRun(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireEmployeeRead(w, r) {
		return
	}
	runID := r.PathValue("runId")
	if _, err := uuid.Parse(runID); err != nil {
		writeError(w, http.StatusNotFound, "EMPLOYEE_RUN_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	run, err := m.store.GetEmployeeRun(r.Context(), orgID, runID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_RUN_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, run)
}

// normalizeEmployeeInput 统一校验创建与更新入参。负责人固定为创建者，
// 避免普通成员把定时运行的账单转嫁给其他人。
func normalizeEmployeeInput(req employeeRequest, ownerID string) (domain.EmployeeInput, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > employeeMaxNameRunes {
		return domain.EmployeeInput{}, errors.New("name 需为 1-40 字")
	}
	roleTitle := strings.TrimSpace(req.RoleTitle)
	if len([]rune(roleTitle)) > employeeMaxRoleRunes {
		return domain.EmployeeInput{}, errors.New("roleTitle 最多 40 字")
	}
	description := strings.TrimSpace(req.Description)
	if len([]rune(description)) > employeeMaxDescriptionRunes {
		return domain.EmployeeInput{}, errors.New("description 最多 500 字")
	}
	systemPrompt := strings.TrimSpace(req.SystemPrompt)
	if len([]rune(systemPrompt)) > employeeMaxPromptRunes {
		return domain.EmployeeInput{}, errors.New("systemPrompt 最多 4000 字")
	}
	instruction := strings.TrimSpace(req.Instruction)
	if instruction == "" || len([]rune(instruction)) > employeeMaxInstructionRunes {
		return domain.EmployeeInput{}, errors.New("instruction 需为 1-4000 字")
	}
	tools, err := normalizeEmployeeTools(req.Tools)
	if err != nil {
		return domain.EmployeeInput{}, err
	}

	timezone := strings.TrimSpace(req.Timezone)
	if timezone == "" {
		timezone = schedule.DefaultTimezone
	}
	if _, err := schedule.LoadLocation(timezone); err != nil {
		return domain.EmployeeInput{}, errors.New("timezone 无效")
	}
	scheduleSpec := strings.Fields(req.Schedule)
	cronSpec := strings.Join(scheduleSpec, " ")
	var nextRunAt *time.Time
	if cronSpec != "" {
		next, err := schedule.Next(cronSpec, timezone, time.Now())
		if err != nil {
			return domain.EmployeeInput{}, errors.New("schedule 需为合法的 5 段 cron 表达式")
		}
		nextRunAt = &next
	}

	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	if !enabled || cronSpec == "" {
		nextRunAt = nil
	}

	return domain.EmployeeInput{
		Name:         name,
		RoleTitle:    roleTitle,
		Description:  description,
		Model:        req.Model,
		SystemPrompt: systemPrompt,
		Instruction:  instruction,
		Tools:        tools,
		Schedule:     cronSpec,
		Timezone:     timezone,
		Enabled:      enabled,
		OwnerID:      ownerID,
		NextRunAt:    nextRunAt,
	}, nil
}

func normalizeEmployeeTools(raw []string) ([]string, error) {
	seen := make(map[string]bool, len(raw))
	result := make([]string, 0, len(raw))
	for _, name := range raw {
		name = strings.TrimSpace(name)
		if name == "" || seen[name] {
			continue
		}
		spec, ok := copilotToolByName(name)
		if !ok {
			return nil, fmt.Errorf("未知工具 %s", name)
		}
		if spec.Risk != toolRiskLow {
			return nil, fmt.Errorf("工具 %s 为高风险写操作，自动运行不允许启用", name)
		}
		seen[name] = true
		result = append(result, name)
	}
	if len(result) > employeeMaxTools {
		return nil, fmt.Errorf("tools 最多 %d 个", employeeMaxTools)
	}
	return result, nil
}
