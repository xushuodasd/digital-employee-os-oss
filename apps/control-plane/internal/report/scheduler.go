package report

import (
	"context"
	"log/slog"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/feishu"
	"github.com/google/uuid"
)

// Store 是调度器依赖的存储能力，使用管理员连接实现跨租户扫描。
type Store interface {
	ListAllReportSchedules(ctx context.Context) ([]domain.ReportSchedule, error)
	CreateReport(
		ctx context.Context,
		orgID, actorID, traceID string,
		input domain.ReportCreate,
	) (domain.Report, bool, error)
	CreateReportDeliveriesForChannels(
		ctx context.Context,
		orgID, reportID, actorID, traceID string,
	) ([]domain.ReportDelivery, error)
	ListPendingReportDeliveries(
		ctx context.Context,
		now time.Time,
		limit int,
	) ([]domain.ReportDeliveryJob, error)
	ClaimReportDelivery(
		ctx context.Context,
		orgID, deliveryID string,
		now time.Time,
	) (bool, error)
	FinishReportDelivery(ctx context.Context, orgID, deliveryID, status, lastError string) error
}

// Sender 负责把汇报卡片推送到外部渠道。
type Sender interface {
	SendReportCard(ctx context.Context, targetURL, secret string, card feishu.Card) error
}

// Scheduler 定期生成自然周/月汇报，并重试未完成的投递。
type Scheduler struct {
	store            Store
	sender           Sender
	logger           *slog.Logger
	generateInterval time.Duration
	deliveryInterval time.Duration
}

func NewScheduler(
	store Store,
	sender Sender,
	logger *slog.Logger,
	generateInterval, deliveryInterval time.Duration,
) *Scheduler {
	if generateInterval <= 0 {
		generateInterval = 10 * time.Minute
	}
	if deliveryInterval <= 0 {
		deliveryInterval = time.Minute
	}
	return &Scheduler{
		store:            store,
		sender:           sender,
		logger:           logger,
		generateInterval: generateInterval,
		deliveryInterval: deliveryInterval,
	}
}

// Run 启动即执行一次，之后分别按周期扫描生成与投递。
func (s *Scheduler) Run(ctx context.Context) {
	now := time.Now().UTC()
	generated := s.GenerateOnce(ctx, now)
	sent, failed := s.DeliverOnce(ctx, now)
	s.logger.Info("report scheduler started", "generated", generated, "sent", sent, "failed", failed)

	generateTicker := time.NewTicker(s.generateInterval)
	defer generateTicker.Stop()
	deliveryTicker := time.NewTicker(s.deliveryInterval)
	defer deliveryTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-generateTicker.C:
			s.GenerateOnce(ctx, time.Now().UTC())
		case <-deliveryTicker.C:
			s.DeliverOnce(ctx, time.Now().UTC())
		}
	}
}

// GenerateOnce 扫描启用周报/月报的租户并幂等生成上一周期汇报。
// 唯一索引保证重复扫描不会重复生成，只有新建的汇报才会自动补建投递。
func (s *Scheduler) GenerateOnce(ctx context.Context, now time.Time) int {
	schedules, err := s.store.ListAllReportSchedules(ctx)
	if err != nil {
		s.logger.Warn("list report schedules failed", "err", err)
		return 0
	}
	generated := 0
	for _, schedule := range schedules {
		traceID := uuid.NewString()
		kinds := make([]string, 0, 2)
		if schedule.WeeklyEnabled {
			kinds = append(kinds, domain.ReportKindWeekly)
		}
		if schedule.MonthlyEnabled {
			kinds = append(kinds, domain.ReportKindMonthly)
		}
		for _, kind := range kinds {
			report, created, err := s.store.CreateReport(
				ctx, schedule.OrgID, "", traceID, domain.ReportCreate{Kind: kind},
			)
			if err != nil {
				s.logger.Warn("generate scheduled report failed",
					"org_id", schedule.OrgID, "kind", kind, "err", err)
				continue
			}
			if !created {
				continue
			}
			generated++
			s.logger.Info("scheduled report generated",
				"org_id", schedule.OrgID, "report_id", report.ID, "kind", kind, "title", report.Title)
			deliveries, err := s.store.CreateReportDeliveriesForChannels(
				ctx, schedule.OrgID, report.ID, "", traceID,
			)
			if err != nil {
				s.logger.Warn("enqueue report deliveries failed",
					"org_id", schedule.OrgID, "report_id", report.ID, "err", err)
				continue
			}
			if len(deliveries) > 0 {
				s.logger.Info("report deliveries enqueued",
					"org_id", schedule.OrgID, "report_id", report.ID, "count", len(deliveries))
			}
		}
	}
	return generated
}

// DeliverOnce 领取到期投递并推送飞书；失败按尝试次数退避后由后续扫描重试。
func (s *Scheduler) DeliverOnce(ctx context.Context, now time.Time) (sent, failed int) {
	jobs, err := s.store.ListPendingReportDeliveries(ctx, now, 20)
	if err != nil {
		s.logger.Warn("list pending report deliveries failed", "err", err)
		return 0, 0
	}
	for _, job := range jobs {
		claimed, err := s.store.ClaimReportDelivery(ctx, job.Delivery.OrgID, job.Delivery.ID, now)
		if err != nil {
			s.logger.Warn("claim report delivery failed", "delivery_id", job.Delivery.ID, "err", err)
			continue
		}
		if !claimed {
			continue
		}
		sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		sendErr := s.sender.SendReportCard(sendCtx, job.Channel.TargetURL, job.Channel.Secret, deliveryCard(job))
		cancel()

		status := domain.ReportDeliverySent
		message := ""
		if sendErr != nil {
			status = domain.ReportDeliveryFailed
			message = truncate(sendErr.Error(), 300)
			failed++
		} else {
			sent++
		}
		if err := s.store.FinishReportDelivery(
			ctx, job.Delivery.OrgID, job.Delivery.ID, status, message,
		); err != nil {
			s.logger.Warn("finish report delivery failed", "delivery_id", job.Delivery.ID, "err", err)
		}
	}
	return sent, failed
}

func deliveryCard(job domain.ReportDeliveryJob) feishu.Card {
	return feishu.Card{
		Title:   job.Title,
		Summary: job.Summary,
		Lines: []string{
			"**周期**：" + job.Period.Label,
			"请打开 DEOS 汇报中心查看完整指标、导出与投递记录。",
		},
		Footer: "DEOS 汇报中心 · 定时投递",
	}
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	for limit > 0 && (value[limit]&0xC0) == 0x80 {
		limit--
	}
	return value[:limit] + "…"
}
