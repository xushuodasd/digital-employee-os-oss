package employee

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/safe"
	"github.com/deos/control-plane/internal/store"
)

// DueClaimer 由 store.EmployeeScheduler 实现：跨租户领取到期员工并推进下次运行时间。
// GetUser 用当前租户的最新账号状态与角色复核运行主体，不能依赖领取时的快照。
type DueClaimer interface {
	ClaimDue(ctx context.Context, now time.Time, limit int) ([]domain.DigitalEmployee, error)
	FailStaleRuns(ctx context.Context, before time.Time) (int64, error)
	GetUser(ctx context.Context, orgID, userID string) (domain.User, error)
}

// TokenIssuer 为定时运行签发负责人身份的 JWT，保证网关计费与审计归属正确。
type TokenIssuer interface {
	Issue(user domain.LoginUser) (string, time.Time, error)
}

const (
	schedulerDefaultInterval = 30 * time.Second
	schedulerStaleAfter      = 30 * time.Minute
	schedulerBatchLimit      = 50
	schedulerRunTimeout      = 3 * time.Minute
)

// Scheduler 周期扫描到期员工并执行。它是无状态的，多实例部署时依赖
// ClaimDue 的 FOR UPDATE SKIP LOCKED 避免重复运行。
type Scheduler struct {
	claimer  DueClaimer
	runner   *Runner
	tokens   TokenIssuer
	logger   *slog.Logger
	interval time.Duration
}

func NewScheduler(
	claimer DueClaimer,
	runner *Runner,
	tokens TokenIssuer,
	logger *slog.Logger,
	interval time.Duration,
) *Scheduler {
	if interval <= 0 {
		interval = schedulerDefaultInterval
	}
	return &Scheduler{
		claimer:  claimer,
		runner:   runner,
		tokens:   tokens,
		logger:   logger,
		interval: interval,
	}
}

// Run 阻塞运行调度循环，直到 ctx 取消。
func (s *Scheduler) Run(ctx context.Context) {
	s.logger.Info("employee scheduler started", "interval", s.interval.String())
	safe.Run(s.logger, "employee scheduler tick", func() { s.tick(ctx) })
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			s.logger.Info("employee scheduler stopped")
			return
		case <-ticker.C:
			safe.Run(s.logger, "employee scheduler tick", func() { s.tick(ctx) })
		}
	}
}

func (s *Scheduler) tick(ctx context.Context) {
	now := time.Now().UTC()
	if count, err := s.claimer.FailStaleRuns(ctx, now.Add(-schedulerStaleAfter)); err != nil {
		s.logger.Error("employee scheduler recover stale runs", "err", err)
	} else if count > 0 {
		s.logger.Warn("employee scheduler marked stale runs failed", "count", count)
	}

	due, err := s.claimer.ClaimDue(ctx, now, schedulerBatchLimit)
	if err != nil {
		s.logger.Error("employee scheduler claim due", "err", err)
		return
	}
	for _, item := range due {
		if ctx.Err() != nil {
			return
		}
		s.execute(ctx, item)
	}
}

func (s *Scheduler) execute(ctx context.Context, item domain.DigitalEmployee) {
	// 领取时只带了员工配置，运行前必须按当前租户重新读取负责人。
	// 停用、移出组织或失去运行权限的账号不能再签发令牌或创建运行。
	user, err := s.claimer.GetUser(ctx, item.OrgID, item.OwnerID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.logger.Warn("employee scheduler skip run: owner unavailable",
				"employee_id", item.ID,
				"owner_id", item.OwnerID,
			)
		} else {
			// 数据库等临时故障按本次运行失败处理，不修改员工配置，下个周期会重新复核。
			s.logger.Error("employee scheduler load owner",
				"employee_id", item.ID,
				"owner_id", item.OwnerID,
				"err", err,
			)
		}
		return
	}
	if user.ID != item.OwnerID || user.OrgID != item.OrgID || user.Status != "active" {
		s.logger.Warn("employee scheduler skip run: owner inactive",
			"employee_id", item.ID,
			"owner_id", item.OwnerID,
			"status", user.Status,
		)
		return
	}

	permissions := domain.EffectivePermissions(user.Roles, user.Permissions)
	if !domain.HasPermission(permissions, string(domain.PermissionEmployeeManage)) {
		s.logger.Warn("employee scheduler skip run: owner lacks permission",
			"employee_id", item.ID,
			"owner_id", item.OwnerID,
			"roles", user.Roles,
		)
		return
	}

	token, _, err := s.tokens.Issue(domain.LoginUser{
		ID:              user.ID,
		OrgID:           user.OrgID,
		Roles:           append([]string(nil), user.Roles...),
		RolePermissions: append([]string(nil), user.Permissions...),
	})
	if err != nil {
		s.logger.Error("employee scheduler issue token", "employee_id", item.ID, "err", err)
		return
	}

	run, err := s.runner.Start(ctx, item, domain.RunTriggerSchedule, item.OwnerID, "", "")
	if err != nil {
		s.logger.Error("employee scheduler create run", "employee_id", item.ID, "err", err)
		return
	}

	runCtx, cancel := context.WithTimeout(ctx, schedulerRunTimeout)
	defer cancel()
	updated, err := s.runner.Execute(runCtx, item, run, token)
	if err != nil {
		s.logger.Warn("employee scheduled run failed",
			"employee_id", item.ID,
			"run_id", run.ID,
			"err", err,
		)
		return
	}
	s.logger.Info("employee scheduled run finished",
		"employee_id", item.ID,
		"run_id", updated.ID,
		"cost_micros", updated.CostMicros,
	)
}
