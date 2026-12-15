package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const employeeColumns = `e.id, e.org_id, e.name, e.role_title, e.description, e.model,
	e.system_prompt, e.instruction, e.tools, e.schedule, e.timezone, e.enabled,
	e.owner_id::text, e.next_run_at, e.last_run_at, e.created_at, e.updated_at`

// employeeStatsJoin 按今日运行数据为每个员工计算汇总，避免前端再发多次请求。
const employeeStatsJoin = `
	LEFT JOIN LATERAL (
		SELECT
			count(*) FILTER (WHERE r.created_at >= date_trunc('day', now())) AS today_runs,
			count(*) FILTER (WHERE r.created_at >= date_trunc('day', now())
				AND r.status = 'succeeded') AS today_succeeded,
			COALESCE(sum(r.cost_micros) FILTER (WHERE r.created_at >= date_trunc('day', now())), 0) AS today_cost,
			(SELECT lr.status FROM employee_runs lr
			 WHERE lr.org_id = e.org_id AND lr.employee_id = e.id
			 ORDER BY lr.created_at DESC LIMIT 1) AS last_status
		FROM employee_runs r
		WHERE r.org_id = e.org_id AND r.employee_id = e.id
	) s ON true`

func scanEmployee(row pgx.Row, withStats bool) (domain.DigitalEmployee, error) {
	var employee domain.DigitalEmployee
	var todayRuns, todaySucceeded int64
	var todayCost int64
	var lastStatus string
	targets := []any{
		&employee.ID,
		&employee.OrgID,
		&employee.Name,
		&employee.RoleTitle,
		&employee.Description,
		&employee.Model,
		&employee.SystemPrompt,
		&employee.Instruction,
		&employee.Tools,
		&employee.Schedule,
		&employee.Timezone,
		&employee.Enabled,
		&employee.OwnerID,
		&employee.NextRunAt,
		&employee.LastRunAt,
		&employee.CreatedAt,
		&employee.UpdatedAt,
	}
	if withStats {
		targets = append(targets, &todayRuns, &todaySucceeded, &todayCost, &lastStatus)
	}
	if err := row.Scan(targets...); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.DigitalEmployee{}, ErrNotFound
		}
		return domain.DigitalEmployee{}, err
	}
	if employee.Tools == nil {
		employee.Tools = []string{}
	}
	if withStats {
		employee.TodayRuns = int(todayRuns)
		employee.TodaySucceeded = int(todaySucceeded)
		employee.TodayCostMicros = todayCost
		employee.LastRunStatus = lastStatus
		employee.SuccessRate = successRate(employee.TodayRuns, employee.TodaySucceeded)
	}
	return employee, nil
}

func (p *Postgres) ListEmployees(ctx context.Context, orgID string) ([]domain.DigitalEmployee, error) {
	items := make([]domain.DigitalEmployee, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+employeeColumns+`,
			       COALESCE(s.today_runs, 0), COALESCE(s.today_succeeded, 0),
			       COALESCE(s.today_cost, 0), COALESCE(s.last_status, '')
			FROM digital_employees e
			`+employeeStatsJoin+`
			WHERE e.org_id = $1
			ORDER BY e.created_at
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			employee, err := scanEmployee(rows, true)
			if err != nil {
				return err
			}
			items = append(items, employee)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list employees: %w", err)
	}
	return items, nil
}

func (p *Postgres) GetEmployee(ctx context.Context, orgID, employeeID string) (domain.DigitalEmployee, error) {
	var employee domain.DigitalEmployee
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		employee, err = scanEmployee(tx.QueryRow(ctx, `
			SELECT `+employeeColumns+`,
			       COALESCE(s.today_runs, 0), COALESCE(s.today_succeeded, 0),
			       COALESCE(s.today_cost, 0), COALESCE(s.last_status, '')
			FROM digital_employees e
			`+employeeStatsJoin+`
			WHERE e.org_id = $1 AND e.id = $2
		`, orgID, employeeID), true)
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.DigitalEmployee{}, ErrNotFound
	}
	if err != nil {
		return domain.DigitalEmployee{}, fmt.Errorf("get employee: %w", err)
	}
	return employee, nil
}

func (p *Postgres) CreateEmployee(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.EmployeeInput,
) (domain.DigitalEmployee, error) {
	var employeeID string
	tools := input.Tools
	if tools == nil {
		tools = []string{}
	}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			INSERT INTO digital_employees (
				org_id, name, role_title, description, model, system_prompt, instruction,
				tools, schedule, timezone, enabled, owner_id, next_run_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			RETURNING id
		`, orgID, input.Name, input.RoleTitle, input.Description, input.Model,
			input.SystemPrompt, input.Instruction, tools, input.Schedule,
			input.Timezone, input.Enabled, input.OwnerID, input.NextRunAt,
		).Scan(&employeeID)
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "employee.create", "employee", employeeID, "", traceID)
	})
	if err != nil {
		return domain.DigitalEmployee{}, fmt.Errorf("create employee: %w", err)
	}
	return p.GetEmployee(ctx, orgID, employeeID)
}

func (p *Postgres) UpdateEmployee(
	ctx context.Context,
	orgID, employeeID, actorID, traceID string,
	input domain.EmployeeInput,
) (domain.DigitalEmployee, error) {
	tools := input.Tools
	if tools == nil {
		tools = []string{}
	}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE digital_employees
			SET name = $3, role_title = $4, description = $5, model = $6,
			    system_prompt = $7, instruction = $8, tools = $9, schedule = $10,
			    timezone = $11, enabled = $12, owner_id = $13, next_run_at = $14,
			    updated_at = now()
			WHERE id = $1 AND org_id = $2
		`, employeeID, orgID, input.Name, input.RoleTitle, input.Description, input.Model,
			input.SystemPrompt, input.Instruction, tools, input.Schedule,
			input.Timezone, input.Enabled, input.OwnerID, input.NextRunAt,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "employee.update", "employee", employeeID, "", traceID)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.DigitalEmployee{}, ErrNotFound
	}
	if err != nil {
		return domain.DigitalEmployee{}, fmt.Errorf("update employee: %w", err)
	}
	return p.GetEmployee(ctx, orgID, employeeID)
}

func (p *Postgres) DeleteEmployee(ctx context.Context, orgID, employeeID, actorID, traceID string) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM digital_employees WHERE id = $1 AND org_id = $2
		`, employeeID, orgID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "employee.delete", "employee", employeeID, "", traceID)
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("delete employee: %w", err)
	}
	return nil
}

func (p *Postgres) EmployeeSummary(ctx context.Context, orgID string) (domain.EmployeeSummary, error) {
	var summary domain.EmployeeSummary
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT
				(SELECT count(*) FROM employee_runs r
				 WHERE r.org_id = $1 AND r.created_at >= date_trunc('day', now())),
				(SELECT count(*) FROM employee_runs r
				 WHERE r.org_id = $1 AND r.created_at >= date_trunc('day', now())
				   AND r.status = 'succeeded'),
				(SELECT COALESCE(sum(r.cost_micros), 0) FROM employee_runs r
				 WHERE r.org_id = $1 AND r.created_at >= date_trunc('day', now())),
				(SELECT count(*) FROM digital_employees e WHERE e.org_id = $1 AND e.enabled),
				(SELECT count(*) FROM digital_employees e WHERE e.org_id = $1)
		`, orgID).Scan(
			&summary.TodayRuns,
			&summary.TodaySucceeded,
			&summary.TodayCostMicros,
			&summary.ActiveEmployees,
			&summary.TotalEmployees,
		)
	})
	if err != nil {
		return domain.EmployeeSummary{}, fmt.Errorf("employee summary: %w", err)
	}
	summary.SuccessRate = successRate(summary.TodayRuns, summary.TodaySucceeded)
	return summary, nil
}

const employeeRunColumns = `r.id, r.org_id, r.employee_id, COALESCE(e.name, ''),
	r.trigger, r.status, r.input, r.output, r.error_message,
	r.prompt_tokens, r.completion_tokens, r.cost_micros, r.steps,
	r.trace_id, COALESCE(r.requested_by::text, ''), r.started_at, r.finished_at, r.created_at`

func scanEmployeeRun(row pgx.Row) (domain.EmployeeRun, error) {
	var run domain.EmployeeRun
	var steps []byte
	err := row.Scan(
		&run.ID,
		&run.OrgID,
		&run.EmployeeID,
		&run.EmployeeName,
		&run.Trigger,
		&run.Status,
		&run.Input,
		&run.Output,
		&run.ErrorMessage,
		&run.PromptTokens,
		&run.CompletionTokens,
		&run.CostMicros,
		&steps,
		&run.TraceID,
		&run.RequestedBy,
		&run.StartedAt,
		&run.FinishedAt,
		&run.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.EmployeeRun{}, ErrNotFound
	}
	if err != nil {
		return domain.EmployeeRun{}, err
	}
	run.Steps = make([]domain.EmployeeRunStep, 0)
	if len(steps) > 0 {
		if err := json.Unmarshal(steps, &run.Steps); err != nil {
			return domain.EmployeeRun{}, fmt.Errorf("decode run steps: %w", err)
		}
	}
	return run, nil
}

func (p *Postgres) ListEmployeeRuns(
	ctx context.Context,
	orgID, employeeID string,
	limit int,
) ([]domain.EmployeeRun, error) {
	items := make([]domain.EmployeeRun, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		query := `
			SELECT ` + employeeRunColumns + `
			FROM employee_runs r
			LEFT JOIN digital_employees e ON e.id = r.employee_id
			WHERE r.org_id = $1`
		args := []any{orgID}
		if employeeID != "" {
			query += " AND r.employee_id = $2"
			args = append(args, employeeID)
		}
		query += fmt.Sprintf(" ORDER BY r.created_at DESC LIMIT $%d", len(args)+1)
		args = append(args, limit)

		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			run, err := scanEmployeeRun(rows)
			if err != nil {
				return err
			}
			items = append(items, run)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list employee runs: %w", err)
	}
	return items, nil
}

func (p *Postgres) GetEmployeeRun(ctx context.Context, orgID, runID string) (domain.EmployeeRun, error) {
	var run domain.EmployeeRun
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		run, err = scanEmployeeRun(tx.QueryRow(ctx, `
			SELECT `+employeeRunColumns+`
			FROM employee_runs r
			LEFT JOIN digital_employees e ON e.id = r.employee_id
			WHERE r.org_id = $1 AND r.id = $2
		`, orgID, runID))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.EmployeeRun{}, ErrNotFound
	}
	if err != nil {
		return domain.EmployeeRun{}, fmt.Errorf("get employee run: %w", err)
	}
	return run, nil
}

func (p *Postgres) CreateEmployeeRun(
	ctx context.Context,
	orgID, employeeID, trigger, requestedBy, input, traceID string,
) (domain.EmployeeRun, error) {
	var runID string
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM digital_employees WHERE id = $1 AND org_id = $2
			)
		`, employeeID, orgID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		return tx.QueryRow(ctx, `
			INSERT INTO employee_runs (org_id, employee_id, trigger, status, input, trace_id, requested_by)
			VALUES ($1, $2, $3, 'queued', $4, $5, $6)
			RETURNING id
		`, orgID, employeeID, trigger, input, traceID, nullable(requestedBy)).Scan(&runID)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.EmployeeRun{}, ErrNotFound
	}
	if err != nil {
		return domain.EmployeeRun{}, fmt.Errorf("create employee run: %w", err)
	}
	return p.GetEmployeeRun(ctx, orgID, runID)
}

func (p *Postgres) StartEmployeeRun(ctx context.Context, orgID, runID string) (domain.EmployeeRun, error) {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var actorID string
		err := tx.QueryRow(ctx, `
			UPDATE employee_runs
			SET status = 'running', started_at = COALESCE(started_at, now())
			WHERE id = $1 AND org_id = $2 AND status IN ('queued', 'running')
			RETURNING COALESCE(requested_by::text, '')
		`, runID, orgID).Scan(&actorID)
		if errors.Is(err, pgx.ErrNoRows) {
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM employee_runs WHERE id = $1 AND org_id = $2)
			`, runID, orgID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return ErrNotFound
			}
			return ErrConflict
		}
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "employee.run.start", "employee_run", runID, "", "")
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrConflict) {
		return domain.EmployeeRun{}, err
	}
	if err != nil {
		return domain.EmployeeRun{}, fmt.Errorf("start employee run: %w", err)
	}
	return p.GetEmployeeRun(ctx, orgID, runID)
}

func (p *Postgres) FinishEmployeeRun(
	ctx context.Context,
	orgID, runID string,
	result domain.EmployeeRunResult,
) (domain.EmployeeRun, error) {
	steps, err := json.Marshal(result.Steps)
	if err != nil {
		return domain.EmployeeRun{}, fmt.Errorf("encode run steps: %w", err)
	}
	if result.Steps == nil {
		steps = []byte("[]")
	}
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var employeeID, requestedBy, currentTrace string
		err := tx.QueryRow(ctx, `
			UPDATE employee_runs
			SET status = $3,
			    output = $4,
			    error_message = $5,
			    prompt_tokens = $6,
			    completion_tokens = $7,
			    cost_micros = $8,
			    steps = $9::jsonb,
			    trace_id = CASE WHEN $10 = '' THEN trace_id ELSE $10 END,
			    finished_at = now()
			WHERE id = $1 AND org_id = $2
			RETURNING employee_id, COALESCE(requested_by::text, ''), trace_id
		`, runID, orgID, result.Status, result.Output, result.ErrorMessage,
			result.PromptTokens, result.CompletionTokens, result.CostMicros,
			string(steps), result.TraceID,
		).Scan(&employeeID, &requestedBy, &currentTrace)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE digital_employees
			SET last_run_at = now(), updated_at = now()
			WHERE id = $1 AND org_id = $2
		`, employeeID, orgID); err != nil {
			return err
		}
		action := "employee.run.finish"
		if result.Status == domain.RunFailed {
			action = "employee.run.fail"
		}
		return insertAudit(ctx, tx, orgID, requestedBy, action, "employee_run", runID, "", currentTrace)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.EmployeeRun{}, ErrNotFound
	}
	if err != nil {
		return domain.EmployeeRun{}, fmt.Errorf("finish employee run: %w", err)
	}
	return p.GetEmployeeRun(ctx, orgID, runID)
}
