package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/schedule"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// EmployeeScheduler 负责任务调度中的跨租户批处理：它必须使用表所有者连接
// （绕过 RLS），参考 cmd/renewals 的做法，不要用租户应用角色运行。
type EmployeeScheduler struct {
	pool *pgxpool.Pool
}

func NewEmployeeScheduler(pool *pgxpool.Pool) *EmployeeScheduler {
	return &EmployeeScheduler{pool: pool}
}

// GetUser 复用租户作用域的账号读取逻辑，供调度器在签发运行令牌前复核
// 负责人是否仍属于当前组织、是否启用以及最新角色与权限。
func (s *EmployeeScheduler) GetUser(ctx context.Context, orgID, userID string) (domain.User, error) {
	user, err := NewPostgres(s.pool).GetUser(ctx, orgID, userID)
	if err != nil {
		return domain.User{}, err
	}
	if user.ID != userID || user.OrgID != orgID {
		return domain.User{}, ErrNotFound
	}
	return user, nil
}

// ClaimDue 选出到期员工并推进 next_run_at，返回本次应运行的员工。
// 通过 FOR UPDATE SKIP LOCKED 保证多实例调度时同一员工不会被重复领取。
func (s *EmployeeScheduler) ClaimDue(
	ctx context.Context,
	now time.Time,
	limit int,
) ([]domain.DigitalEmployee, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	claimed := make([]domain.DigitalEmployee, 0)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin claim due: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx, `
		SELECT `+employeeColumns+`
		FROM digital_employees e
		WHERE e.enabled AND e.schedule <> '' AND e.next_run_at IS NOT NULL AND e.next_run_at <= $1
		ORDER BY e.next_run_at
		LIMIT $2
		FOR UPDATE SKIP LOCKED
	`, now, limit)
	if err != nil {
		return nil, fmt.Errorf("select due employees: %w", err)
	}
	for rows.Next() {
		employee, err := scanEmployee(rows, false)
		if err != nil {
			rows.Close()
			return nil, err
		}
		claimed = append(claimed, employee)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	for index := range claimed {
		employee := claimed[index]
		next, err := schedule.Next(employee.Schedule, employee.Timezone, now)
		if err != nil {
			// 排班表达式损坏时暂停该员工，避免每分钟重复空跑。
			if _, err := tx.Exec(ctx, `
				UPDATE digital_employees
				SET enabled = false, next_run_at = NULL, updated_at = now()
				WHERE id = $1
			`, employee.ID); err != nil {
				return nil, fmt.Errorf("disable invalid employee: %w", err)
			}
			continue
		}
		if _, err := tx.Exec(ctx, `
			UPDATE digital_employees SET next_run_at = $2 WHERE id = $1
		`, employee.ID, next); err != nil {
			return nil, fmt.Errorf("advance next run: %w", err)
		}
		claimed[index].NextRunAt = &next
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit claim due: %w", err)
	}
	return claimed, nil
}

// FailStaleRuns 把长时间停留在 queued/running 的运行标记为失败，
// 用于调度进程重启后回收中断任务，避免界面一直显示运行中。
func (s *EmployeeScheduler) FailStaleRuns(ctx context.Context, before time.Time) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		UPDATE employee_runs
		SET status = 'failed',
		    error_message = CASE WHEN error_message = '' THEN '调度进程中断，任务未完成' ELSE error_message END,
		    finished_at = now()
		WHERE status IN ('queued', 'running') AND created_at < $1
	`, before)
	if err != nil {
		return 0, fmt.Errorf("fail stale runs: %w", err)
	}
	return tag.RowsAffected(), nil
}

// FailStaleDesktopTasks 回收重启后卡在 queued/running 的桌面任务。
// 与员工运行一样使用表所有者连接，可以跨租户清理。
// 已过期仍未决策的确认记录会被标记 expired，对应 awaiting 任务标记失败。
func (s *EmployeeScheduler) FailStaleDesktopTasks(ctx context.Context, before time.Time) (int64, error) {
	if _, err := s.pool.Exec(ctx, `
		UPDATE task_confirmations SET status = 'expired', decided_at = COALESCE(decided_at, now())
		WHERE status = 'pending' AND expires_at < now()
	`); err != nil {
		return 0, fmt.Errorf("expire task confirmations: %w", err)
	}
	tag, err := s.pool.Exec(ctx, desktopRecoveryCandidates+applyDesktopRecovery, before)
	if err != nil {
		return 0, fmt.Errorf("recover stale desktop tasks: %w", err)
	}
	return tag.RowsAffected(), nil
}

// ClaimDesktopTaskLease 以 SKIP LOCKED 领取一条排队任务并写入租约，供幂等恢复执行。
func (s *EmployeeScheduler) ClaimDesktopTaskLease(
	ctx context.Context,
	leaseFor time.Duration,
) (domain.DesktopTask, bool, error) {
	if leaseFor <= 0 {
		leaseFor = 3 * time.Minute
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return domain.DesktopTask{}, false, fmt.Errorf("begin desktop lease claim: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var taskID, orgID, userID string
	err = tx.QueryRow(ctx, `
		WITH next AS (
			SELECT id, org_id, user_id
			FROM desktop_tasks
			WHERE status = 'queued'
			  AND (lease_until IS NULL OR lease_until < now())
			ORDER BY created_at, id
			LIMIT 1
			FOR UPDATE SKIP LOCKED
		)
		UPDATE desktop_tasks t
		SET status = 'running',
		    started_at = COALESCE(started_at, now()),
		    updated_at = now(),
		    lease_id = gen_random_uuid(),
		    lease_until = now() + ($1::bigint * interval '1 millisecond'),
		    attempt_count = attempt_count + 1
		FROM next
		WHERE t.id = next.id
		RETURNING t.id::text, t.org_id::text, t.user_id::text
	`, leaseFor.Milliseconds()).Scan(&taskID, &orgID, &userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.DesktopTask{}, false, nil
	}
	if err != nil {
		return domain.DesktopTask{}, false, fmt.Errorf("claim desktop task lease: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return domain.DesktopTask{}, false, fmt.Errorf("commit desktop lease claim: %w", err)
	}

	task, err := NewPostgres(s.pool).GetDesktopTask(ctx, orgID, userID, taskID)
	if err != nil {
		return domain.DesktopTask{}, false, err
	}
	return task, true, nil
}
