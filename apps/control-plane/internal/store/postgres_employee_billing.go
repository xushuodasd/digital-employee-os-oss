package store

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

// billingAggregate 是 SQL 聚合出来的原始计数，统一转换为账单汇总类型。
type billingAggregate struct {
	runs             int64
	succeeded        int64
	failed           int64
	promptTokens     int64
	completionTokens int64
	costMicros       int64
	avgDurationMs    float64
}

func (a billingAggregate) totals() domain.EmployeeBillingTotals {
	totals := domain.EmployeeBillingTotals{
		Runs:             int(a.runs),
		Succeeded:        int(a.succeeded),
		Failed:           int(a.failed),
		PromptTokens:     int(a.promptTokens),
		CompletionTokens: int(a.completionTokens),
		TotalTokens:      int(a.promptTokens + a.completionTokens),
		CostMicros:       a.costMicros,
		AvgDurationMs:    int64(math.Round(a.avgDurationMs)),
	}
	totals.SuccessRate = successRate(totals.Runs, totals.Succeeded)
	return totals
}

const employeeBillingAggregateColumns = `
	COALESCE(count(r.status), 0),
	COALESCE(count(r.status) FILTER (WHERE r.status = 'succeeded'), 0),
	COALESCE(count(r.status) FILTER (WHERE r.status = 'failed'), 0),
	COALESCE(sum(r.prompt_tokens), 0),
	COALESCE(sum(r.completion_tokens), 0),
	COALESCE(sum(r.cost_micros), 0),
	COALESCE(avg(EXTRACT(EPOCH FROM (r.finished_at - r.started_at)) * 1000)
		FILTER (WHERE r.started_at IS NOT NULL AND r.finished_at IS NOT NULL), 0)`

// employeeUsageCTE 把员工运行与员工名下的桌面 / Agent 终态任务合并为统一用量来源。
// 桌面 / Agent 任务按 source 作为触发方式，员工运行保留 manual / schedule。
const employeeUsageCTE = `
	WITH usage AS (
		SELECT r.employee_id, r.status, r.trigger AS origin,
		       r.prompt_tokens, r.completion_tokens, r.cost_micros,
		       r.created_at, r.started_at, r.finished_at
		FROM employee_runs r
		WHERE r.org_id = $1 AND r.created_at >= $2 AND r.created_at < $3
		UNION ALL
		SELECT t.employee_id, t.status, t.source AS origin,
		       t.prompt_tokens, t.completion_tokens, t.cost_micros,
		       t.created_at, t.started_at, t.finished_at
		FROM desktop_tasks t
		WHERE t.org_id = $1 AND t.employee_id IS NOT NULL
		  AND t.created_at >= $2 AND t.created_at < $3
		  AND t.status IN ('succeeded', 'failed', 'cancelled')
	)`

func scanBillingAggregate(row pgx.Row, extra ...any) (billingAggregate, error) {
	var aggregate billingAggregate
	targets := make([]any, 0, len(extra)+7)
	targets = append(targets, extra...)
	targets = append(targets,
		&aggregate.runs,
		&aggregate.succeeded,
		&aggregate.failed,
		&aggregate.promptTokens,
		&aggregate.completionTokens,
		&aggregate.costMicros,
		&aggregate.avgDurationMs,
	)
	err := row.Scan(targets...)
	return aggregate, err
}

func (p *Postgres) EmployeeBillingOverview(
	ctx context.Context,
	orgID string,
	from, to time.Time,
) (domain.EmployeeBillingOverview, error) {
	overview := domain.EmployeeBillingOverview{
		Month: from.Format("2006-01"),
		From:  from,
		To:    to,
		Items: make([]domain.EmployeeBillingItem, 0),
		Daily: make([]domain.EmployeeBillingDaily, 0),
	}

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, employeeUsageCTE+`
			SELECT e.id::text, e.name, e.role_title, e.model, e.enabled,`+
			employeeBillingAggregateColumns+`
			FROM digital_employees e
			LEFT JOIN usage r ON r.employee_id = e.id
			WHERE e.org_id = $1
			GROUP BY e.id, e.name, e.role_title, e.model, e.enabled, e.created_at
			ORDER BY e.created_at
		`, orgID, from, to)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.EmployeeBillingItem
			aggregate, err := scanBillingAggregate(rows,
				&item.EmployeeID, &item.Name, &item.RoleTitle, &item.Model, &item.Enabled)
			if err != nil {
				return err
			}
			item.EmployeeBillingTotals = aggregate.totals()
			overview.Items = append(overview.Items, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		// 组织总计单独聚合，保证平均耗时按运行次数加权而不是按员工平均。
		totals, err := scanBillingAggregate(tx.QueryRow(ctx, employeeUsageCTE+`
			SELECT`+employeeBillingAggregateColumns+`
			FROM usage r
		`, orgID, from, to))
		if err != nil {
			return err
		}
		overview.Totals = totals.totals()

		dayRows, err := tx.Query(ctx, employeeUsageCTE+`
			SELECT to_char(d.day, 'YYYY-MM-DD'),`+
			employeeBillingAggregateColumns+`
			FROM generate_series($2::date::timestamp, ($3::date - 1)::timestamp, interval '1 day') AS d(day)
			LEFT JOIN usage r
			  ON r.created_at >= d.day::timestamptz
			 AND r.created_at < (d.day + interval '1 day')::timestamptz
			GROUP BY d.day
			ORDER BY d.day
		`, orgID, from, to)
		if err != nil {
			return err
		}
		defer dayRows.Close()
		for dayRows.Next() {
			var day domain.EmployeeBillingDaily
			aggregate, err := scanBillingAggregate(dayRows, &day.Date)
			if err != nil {
				return err
			}
			day.EmployeeBillingTotals = aggregate.totals()
			overview.Daily = append(overview.Daily, day)
		}
		return dayRows.Err()
	})
	if err != nil {
		return domain.EmployeeBillingOverview{}, fmt.Errorf("employee billing overview: %w", err)
	}
	return overview, nil
}

func (p *Postgres) EmployeeBillingDetail(
	ctx context.Context,
	orgID, employeeID string,
	from, to time.Time,
) (domain.EmployeeBillingDetail, error) {
	detail := domain.EmployeeBillingDetail{
		Month:      from.Format("2006-01"),
		From:       from,
		To:         to,
		EmployeeID: employeeID,
		Daily:      make([]domain.EmployeeBillingDaily, 0),
		ByTrigger:  make([]domain.EmployeeBillingTrigger, 0),
		RecentRuns: make([]domain.EmployeeRun, 0),
	}

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			SELECT name, role_title, model, enabled
			FROM digital_employees WHERE id = $1 AND org_id = $2
		`, employeeID, orgID).Scan(
			&detail.Name, &detail.RoleTitle, &detail.Model, &detail.Enabled,
		); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}

		totals, err := scanBillingAggregate(tx.QueryRow(ctx, employeeUsageCTE+`
			SELECT`+employeeBillingAggregateColumns+`
			FROM usage r
			WHERE r.employee_id = $4
		`, orgID, from, to, employeeID))
		if err != nil {
			return err
		}
		detail.Totals = totals.totals()

		dayRows, err := tx.Query(ctx, employeeUsageCTE+`
			SELECT to_char(d.day, 'YYYY-MM-DD'),`+
			employeeBillingAggregateColumns+`
			FROM generate_series($2::date::timestamp, ($3::date - 1)::timestamp, interval '1 day') AS d(day)
			LEFT JOIN usage r
			  ON r.employee_id = $4
			 AND r.created_at >= d.day::timestamptz
			 AND r.created_at < (d.day + interval '1 day')::timestamptz
			GROUP BY d.day
			ORDER BY d.day
		`, orgID, from, to, employeeID)
		if err != nil {
			return err
		}
		defer dayRows.Close()
		for dayRows.Next() {
			var day domain.EmployeeBillingDaily
			aggregate, err := scanBillingAggregate(dayRows, &day.Date)
			if err != nil {
				return err
			}
			day.EmployeeBillingTotals = aggregate.totals()
			detail.Daily = append(detail.Daily, day)
		}
		if err := dayRows.Err(); err != nil {
			return err
		}

		triggerRows, err := tx.Query(ctx, employeeUsageCTE+`
			SELECT r.origin,`+employeeBillingAggregateColumns+`
			FROM usage r
			WHERE r.employee_id = $4
			GROUP BY r.origin
			ORDER BY r.origin
		`, orgID, from, to, employeeID)
		if err != nil {
			return err
		}
		defer triggerRows.Close()
		for triggerRows.Next() {
			var item domain.EmployeeBillingTrigger
			aggregate, err := scanBillingAggregate(triggerRows, &item.Trigger)
			if err != nil {
				return err
			}
			item.EmployeeBillingTotals = aggregate.totals()
			detail.ByTrigger = append(detail.ByTrigger, item)
		}
		return triggerRows.Err()
	})
	if errors.Is(err, ErrNotFound) {
		return domain.EmployeeBillingDetail{}, ErrNotFound
	}
	if err != nil {
		return domain.EmployeeBillingDetail{}, fmt.Errorf("employee billing detail: %w", err)
	}

	// 最近运行复用运行列表查询，保持与员工中心展示一致。
	runs, err := p.ListEmployeeRuns(ctx, orgID, employeeID, 10)
	if err != nil {
		return domain.EmployeeBillingDetail{}, err
	}
	detail.RecentRuns = runs
	return detail, nil
}
