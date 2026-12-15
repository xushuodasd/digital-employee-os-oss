package store

import (
	"context"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

// billingDays 返回账期内按 UTC 天的连续日期，用于补齐零用量日期。
func billingDays(from, to time.Time) []string {
	days := make([]string, 0, 31)
	start := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	for cursor := start; cursor.Before(to) && len(days) < 62; cursor = cursor.AddDate(0, 0, 1) {
		days = append(days, cursor.Format("2006-01-02"))
	}
	return days
}

func inBillingRange(run domain.EmployeeRun, from, to time.Time) bool {
	return inBillingRangeAt(run.CreatedAt, from, to)
}

func inBillingRangeAt(at time.Time, from, to time.Time) bool {
	return !at.Before(from) && at.Before(to)
}

func taskInBillingRange(task domain.DesktopTask, from, to time.Time) bool {
	switch task.Status {
	case domain.DesktopTaskSucceeded, domain.DesktopTaskFailed, domain.DesktopTaskCancelled:
	default:
		return false
	}
	return task.EmployeeID != "" && inBillingRangeAt(task.CreatedAt, from, to)
}

func (m *Memory) EmployeeBillingOverview(
	_ context.Context,
	orgID string,
	from, to time.Time,
) (domain.EmployeeBillingOverview, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	overview := domain.EmployeeBillingOverview{
		Month: from.Format("2006-01"),
		From:  from,
		To:    to,
		Items: make([]domain.EmployeeBillingItem, 0),
		Daily: make([]domain.EmployeeBillingDaily, 0),
	}

	employees := make([]domain.DigitalEmployee, 0)
	for _, employee := range m.employees {
		if employee.OrgID == orgID {
			employees = append(employees, employee)
		}
	}
	sort.Slice(employees, func(i, j int) bool {
		return employees[i].CreatedAt.Before(employees[j].CreatedAt)
	})

	itemIndex := make(map[string]int, len(employees))
	for _, employee := range employees {
		overview.Items = append(overview.Items, domain.EmployeeBillingItem{
			EmployeeID: employee.ID,
			Name:       employee.Name,
			RoleTitle:  employee.RoleTitle,
			Model:      employee.Model,
			Enabled:    employee.Enabled,
		})
		itemIndex[employee.ID] = len(overview.Items) - 1
	}

	dayIndex := make(map[string]int, len(overview.Daily))
	for _, day := range billingDays(from, to) {
		overview.Daily = append(overview.Daily, domain.EmployeeBillingDaily{Date: day})
		dayIndex[day] = len(overview.Daily) - 1
	}

	for _, run := range m.employeeRuns {
		if run.OrgID != orgID || !inBillingRange(run, from, to) {
			continue
		}
		overview.Totals.Merge(run)
		if index, ok := itemIndex[run.EmployeeID]; ok {
			overview.Items[index].Merge(run)
		}
		if index, ok := dayIndex[run.CreatedAt.UTC().Format("2006-01-02")]; ok {
			overview.Daily[index].Merge(run)
		}
	}
	// 员工名下的桌面 / Agent 任务也属于该席位的产出，一并计入员工账单。
	for _, task := range m.desktopTasks {
		if task.OrgID != orgID || !taskInBillingRange(task, from, to) {
			continue
		}
		overview.Totals.MergeTask(task)
		if index, ok := itemIndex[task.EmployeeID]; ok {
			overview.Items[index].MergeTask(task)
		}
		if index, ok := dayIndex[task.CreatedAt.UTC().Format("2006-01-02")]; ok {
			overview.Daily[index].MergeTask(task)
		}
	}

	overview.Totals.Finalize()
	for index := range overview.Items {
		overview.Items[index].Finalize()
	}
	for index := range overview.Daily {
		overview.Daily[index].Finalize()
	}
	return overview, nil
}

func (m *Memory) EmployeeBillingDetail(
	_ context.Context,
	orgID, employeeID string,
	from, to time.Time,
) (domain.EmployeeBillingDetail, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	employee, ok := m.employees[employeeID]
	if !ok || employee.OrgID != orgID {
		return domain.EmployeeBillingDetail{}, ErrNotFound
	}

	detail := domain.EmployeeBillingDetail{
		Month:      from.Format("2006-01"),
		From:       from,
		To:         to,
		EmployeeID: employee.ID,
		Name:       employee.Name,
		RoleTitle:  employee.RoleTitle,
		Model:      employee.Model,
		Enabled:    employee.Enabled,
		Daily:      make([]domain.EmployeeBillingDaily, 0),
		ByTrigger:  make([]domain.EmployeeBillingTrigger, 0),
		RecentRuns: make([]domain.EmployeeRun, 0),
	}

	dayIndex := make(map[string]int, 31)
	for _, day := range billingDays(from, to) {
		detail.Daily = append(detail.Daily, domain.EmployeeBillingDaily{Date: day})
		dayIndex[day] = len(detail.Daily) - 1
	}
	triggerIndex := make(map[string]int, 2)

	runs := make([]domain.EmployeeRun, 0)
	for _, run := range m.employeeRuns {
		if run.OrgID != orgID || run.EmployeeID != employeeID || !inBillingRange(run, from, to) {
			continue
		}
		runs = append(runs, run)
		detail.Totals.Merge(run)
		if index, ok := dayIndex[run.CreatedAt.UTC().Format("2006-01-02")]; ok {
			detail.Daily[index].Merge(run)
		}
		index, ok := triggerIndex[run.Trigger]
		if !ok {
			detail.ByTrigger = append(detail.ByTrigger, domain.EmployeeBillingTrigger{Trigger: run.Trigger})
			index = len(detail.ByTrigger) - 1
			triggerIndex[run.Trigger] = index
		}
		detail.ByTrigger[index].Merge(run)
	}
	for _, task := range m.desktopTasks {
		if task.OrgID != orgID || task.EmployeeID != employeeID || !taskInBillingRange(task, from, to) {
			continue
		}
		detail.Totals.MergeTask(task)
		if index, ok := dayIndex[task.CreatedAt.UTC().Format("2006-01-02")]; ok {
			detail.Daily[index].MergeTask(task)
		}
		trigger := task.Source
		if trigger == "" {
			trigger = "desktop-api"
		}
		index, ok := triggerIndex[trigger]
		if !ok {
			detail.ByTrigger = append(detail.ByTrigger, domain.EmployeeBillingTrigger{Trigger: trigger})
			index = len(detail.ByTrigger) - 1
			triggerIndex[trigger] = index
		}
		detail.ByTrigger[index].MergeTask(task)
	}

	detail.Totals.Finalize()
	for index := range detail.Daily {
		detail.Daily[index].Finalize()
	}
	for index := range detail.ByTrigger {
		detail.ByTrigger[index].Finalize()
	}
	sort.Slice(detail.ByTrigger, func(i, j int) bool {
		return detail.ByTrigger[i].Trigger < detail.ByTrigger[j].Trigger
	})

	sort.Slice(runs, func(i, j int) bool {
		return runs[i].CreatedAt.After(runs[j].CreatedAt)
	})
	if len(runs) > 10 {
		runs = runs[:10]
	}
	for _, run := range runs {
		cloned := run
		cloned.Steps = append([]domain.EmployeeRunStep(nil), run.Steps...)
		detail.RecentRuns = append(detail.RecentRuns, cloned)
	}
	return detail, nil
}
