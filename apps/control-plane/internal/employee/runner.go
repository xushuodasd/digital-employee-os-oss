// Package employee 执行数字员工的运行：创建运行记录、调用 Executor 完成模型与工具循环，
// 并把输出、用量、成本与工具轨迹写回运行记录。
//
// 自动运行与 Copilot 对话的区别：没有人在现场确认，因此只允许白名单内的低危
// 只读工具；高危写操作一律跳过并回填给模型，要求模型在结论中说明未执行原因。
package employee

import (
	"context"
	"errors"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

// Runner 执行员工运行。它是无状态的，可被手动触发与调度器共用。
type Runner struct {
	store    store.EmployeeRunStore
	executor *Executor
}

func NewRunner(st store.EmployeeRunStore, gatewayURL string, toolbox Toolbox) *Runner {
	return &Runner{
		store:    st,
		executor: NewExecutor(gatewayURL, toolbox),
	}
}

// Start 创建一条 queued 运行记录。调度与手动触发都先落库再执行，
// 这样即使执行进程崩溃也能在界面上看到未完成的运行。
func (r *Runner) Start(
	ctx context.Context,
	employee domain.DigitalEmployee,
	trigger, requestedBy, input, traceID string,
) (domain.EmployeeRun, error) {
	if strings.TrimSpace(input) == "" {
		input = employee.Instruction
	}
	return r.store.CreateEmployeeRun(
		ctx, employee.OrgID, employee.ID, trigger, requestedBy, input, traceID,
	)
}

// Execute 执行已经创建的运行，并在结束时写入结果。返回的 error 仅用于调用方
// 记录日志，运行记录内部的失败状态已经落库。
func (r *Runner) Execute(
	ctx context.Context,
	employee domain.DigitalEmployee,
	run domain.EmployeeRun,
	token string,
) (domain.EmployeeRun, error) {
	started, err := r.store.StartEmployeeRun(ctx, employee.OrgID, run.ID)
	if err != nil {
		return run, err
	}

	result := r.executor.Run(ctx, token, ExecutionInput{
		OrgID:        employee.OrgID,
		UserID:       employee.OwnerID,
		Model:        employee.Model,
		SystemPrompt: employee.SystemPrompt,
		Instruction:  employee.Instruction,
		Input:        started.Input,
		Tools:        employee.Tools,
		TraceID:      started.TraceID,
	})
	// 员工自动运行没有人工确认入口，把等待确认折叠为跳过后的成功结论。
	if result.Status == domain.RunAwaitingConfirmation {
		for index := range result.Steps {
			if result.Steps[index].RequiresConfirmation {
				result.Steps[index].Status = domain.RunSkipped
				if result.Steps[index].Detail == "" {
					result.Steps[index].Detail = "高风险工具已跳过，等待人工确认"
				}
			}
		}
		result.Status = domain.RunSucceeded
		if strings.TrimSpace(result.Output) == "" ||
			strings.Contains(result.Output, "等待人工确认") {
			result.Output = "已跳过需要人工确认的高风险操作。"
		}
	}
	return r.finish(ctx, employee, started, result)
}

func (r *Runner) finish(
	ctx context.Context,
	employee domain.DigitalEmployee,
	run domain.EmployeeRun,
	result domain.EmployeeRunResult,
) (domain.EmployeeRun, error) {
	updated, err := r.store.FinishEmployeeRun(ctx, employee.OrgID, run.ID, result)
	if err != nil {
		return run, err
	}
	if result.Status == domain.RunFailed {
		return updated, errors.New(result.ErrorMessage)
	}
	return updated, nil
}
