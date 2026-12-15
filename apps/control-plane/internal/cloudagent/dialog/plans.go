package dialog

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/queue"
)

// The tool receipt contains only host-authored text. WebOS uses the exact
// role/tool/content tuple to offer the existing management view.
const plansAndRunsReceipt = "已读取当前工作区的计划与运行。"
const recentRunCount = 8

// PlanRunReader is the owner-scoped, read-only subset of the WebOS queue API.
type PlanRunReader interface {
	ListPlans(ctx context.Context, orgID, workspaceID, ownerID string) ([]queue.Plan, error)
	ListRuns(ctx context.Context, orgID, workspaceID, ownerID, skill string, limit int) ([]queue.Run, error)
}

func (w *Worker) planRunLookup(job Job) func(context.Context) (string, error) {
	if w.plansAndRuns == nil {
		return nil
	}
	return func(ctx context.Context) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, storeCallTimeout)
		defer cancel()
		plans, err := w.plansAndRuns.ListPlans(ctx, job.OrgID, job.WorkspaceID, job.OwnerID)
		if err != nil {
			return "", planReadError(err)
		}
		runs, err := w.plansAndRuns.ListRuns(ctx, job.OrgID, job.WorkspaceID, job.OwnerID, "", recentRunCount)
		if err != nil {
			return "", planReadError(err)
		}

		// One plan per supported skill. Omit specs, recipients, raw results,
		// checkpoints and errors from both the model and the durable receipt.
		var summary strings.Builder
		fmt.Fprintf(&summary, "计划（%d）", len(plans))
		for _, plan := range plans {
			state := "已暂停"
			if plan.Enabled {
				state = "已启用"
			}
			fmt.Fprintf(&summary, "\n- %s %s，时间 %s %s", plan.Skill, state, plan.Time, plan.Timezone)
			if len(plan.Weekdays) != 0 {
				fmt.Fprintf(&summary, "，ISO 星期 %v", plan.Weekdays)
			}
			if plan.NextRunAt != nil {
				fmt.Fprintf(&summary, "，下次 %s", plan.NextRunAt.Format(time.RFC3339))
			}
		}
		fmt.Fprintf(&summary, "\n最近运行（%d）", len(runs))
		for _, run := range runs {
			fmt.Fprintf(&summary, "\n- %s %s %s %s", run.CreatedAt.Format(time.RFC3339), run.Skill, run.Trigger, run.Status)
		}
		return summary.String(), nil
	}
}

func planReadError(err error) error {
	if errors.Is(err, queue.ErrWorkspaceForbidden) {
		return ErrAuthorization
	}
	return errors.New("无法读取工作区计划与运行")
}
