package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const reportColumns = `
	id::text, org_id::text, kind, title, status, COALESCE(template_id::text, ''),
	period_start, period_end, period_label, summary, metrics, content,
	COALESCE(created_by::text, ''), generated_at, error, created_at, updated_at
`

func (p *Postgres) ListReports(ctx context.Context, orgID string, filter domain.ReportFilter) (domain.ReportList, error) {
	limit := filter.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}
	kind := strings.TrimSpace(filter.Kind)
	if kind != "" && !domain.ReportKindAllowed(kind) {
		return domain.ReportList{}, fmt.Errorf("%w: 汇报类型无效", ErrValidation)
	}

	result := domain.ReportList{Items: []domain.Report{}}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM reports
			WHERE org_id = $1 AND ($2 = '' OR kind = $2)
		`, orgID, kind).Scan(&result.Total); err != nil {
			return fmt.Errorf("count reports: %w", err)
		}
		rows, err := tx.Query(ctx, `
			SELECT `+reportColumns+`
			FROM reports
			WHERE org_id = $1 AND ($2 = '' OR kind = $2)
			ORDER BY created_at DESC
			LIMIT $3 OFFSET $4
		`, orgID, kind, limit, offset)
		if err != nil {
			return fmt.Errorf("list reports: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			report, err := scanReport(rows)
			if err != nil {
				return err
			}
			// 列表不返回完整指标与正文，避免响应过大。
			report.Metrics = domain.Dashboard{}
			report.Content = domain.ReportContent{}
			result.Items = append(result.Items, report)
		}
		return rows.Err()
	})
	if err != nil {
		return domain.ReportList{}, err
	}
	return result, nil
}

func (p *Postgres) GetReport(ctx context.Context, orgID, reportID string) (domain.Report, error) {
	var report domain.Report
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		report, err = scanReport(tx.QueryRow(ctx, `
			SELECT `+reportColumns+`
			FROM reports
			WHERE org_id = $1 AND id = $2
		`, orgID, reportID))
		if err != nil {
			return err
		}
		report.Deliveries, err = listReportDeliveriesTx(ctx, tx, orgID, reportID)
		return err
	})
	if err != nil {
		return domain.Report{}, err
	}
	return report, nil
}

func scanReport(row pgx.Row) (domain.Report, error) {
	var report domain.Report
	var metrics, content []byte
	err := row.Scan(
		&report.ID, &report.OrgID, &report.Kind, &report.Title, &report.Status, &report.TemplateID,
		&report.Period.Start, &report.Period.End, &report.Period.Label, &report.Summary,
		&metrics, &content, &report.CreatedBy, &report.GeneratedAt, &report.Error,
		&report.CreatedAt, &report.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Report{}, ErrNotFound
	}
	if err != nil {
		return domain.Report{}, fmt.Errorf("scan report: %w", err)
	}
	report.Period.Kind = report.Kind
	if len(metrics) > 0 {
		if err := json.Unmarshal(metrics, &report.Metrics); err != nil {
			return domain.Report{}, fmt.Errorf("decode report metrics: %w", err)
		}
	}
	if len(content) > 0 {
		if err := json.Unmarshal(content, &report.Content); err != nil {
			return domain.Report{}, fmt.Errorf("decode report content: %w", err)
		}
	}
	if report.Content.Sections == nil {
		report.Content.Sections = []domain.ReportSection{}
	}
	if report.Content.Conclusions == nil {
		report.Content.Conclusions = []string{}
	}
	return report, nil
}

func (p *Postgres) CreateReport(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.ReportCreate,
) (domain.Report, bool, error) {
	period, err := reportPeriodForInput(input, time.Now().UTC())
	if err != nil {
		return domain.Report{}, false, err
	}
	templates, err := p.reportTemplates(ctx, orgID)
	if err != nil {
		return domain.Report{}, false, err
	}
	template, err := selectReportTemplate(templates, period.Kind, input.TemplateID)
	if err != nil {
		return domain.Report{}, false, err
	}

	dashboard, err := p.Dashboard(ctx, orgID, domain.DashboardQuery{
		Scope:      "all",
		IncludeOrg: true,
		From:       period.Start,
		To:         period.End,
	})
	if err != nil {
		return domain.Report{}, false, err
	}
	content, summary := domain.BuildReportContent(period, template, dashboard)
	title := strings.TrimSpace(input.Title)
	if title == "" {
		title = domain.ReportTitle(period)
	}
	if len(title) > 120 {
		return domain.Report{}, false, fmt.Errorf("%w: 汇报标题不能超过 120 个字符", ErrValidation)
	}
	metricsBody, err := json.Marshal(dashboard)
	if err != nil {
		return domain.Report{}, false, fmt.Errorf("encode report metrics: %w", err)
	}
	contentBody, err := json.Marshal(content)
	if err != nil {
		return domain.Report{}, false, fmt.Errorf("encode report content: %w", err)
	}

	var report domain.Report
	created := false
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		insert := `
			INSERT INTO reports (
				org_id, kind, period_start, period_end, period_label, title, status,
				template_id, summary, metrics, content, created_by, generated_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, now())
		`
		args := []any{
			orgID, period.Kind, period.Start, period.End, period.Label, title, domain.ReportStatusReady,
			nullable(template.ID), summary, string(metricsBody), string(contentBody), nullable(actorID),
		}
		var row pgx.Row
		if period.Kind == domain.ReportKindManual {
			row = tx.QueryRow(ctx, insert+` RETURNING `+reportColumns, args...)
		} else {
			row = tx.QueryRow(ctx, insert+`
				ON CONFLICT (org_id, kind, period_start) WHERE kind IN ('weekly', 'monthly') DO NOTHING
				RETURNING `+reportColumns, args...)
		}
		scanned, scanErr := scanReport(row)
		switch {
		case scanErr == nil:
			report = scanned
			created = true
		case period.Kind != domain.ReportKindManual && errors.Is(scanErr, ErrNotFound):
			existing, loadErr := scanReport(tx.QueryRow(ctx, `
				SELECT `+reportColumns+`
				FROM reports
				WHERE org_id = $1 AND kind = $2 AND period_start = $3
			`, orgID, period.Kind, period.Start))
			if loadErr != nil {
				return loadErr
			}
			report = existing
			return nil
		default:
			return scanErr
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.generate", "report", report.ID, "", traceID)
	})
	if err != nil {
		return domain.Report{}, false, err
	}
	return report, created, nil
}

// reportTemplates 读取租户模板，按默认优先、名称排序。
func (p *Postgres) reportTemplates(ctx context.Context, orgID string) ([]domain.ReportTemplate, error) {
	items := make([]domain.ReportTemplate, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id::text, org_id::text, name, kind, sections, is_default, created_at, updated_at
			FROM report_templates
			WHERE org_id = $1
			ORDER BY is_default DESC, name ASC
		`, orgID)
		if err != nil {
			return fmt.Errorf("list report templates: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var template domain.ReportTemplate
			if err := rows.Scan(
				&template.ID, &template.OrgID, &template.Name, &template.Kind,
				&template.Sections, &template.IsDefault, &template.CreatedAt, &template.UpdatedAt,
			); err != nil {
				return fmt.Errorf("scan report template: %w", err)
			}
			items = append(items, template)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return items, nil
}

func (p *Postgres) ListReportTemplates(ctx context.Context, orgID string) ([]domain.ReportTemplate, error) {
	return p.reportTemplates(ctx, orgID)
}

func (p *Postgres) CreateReportTemplate(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.ReportTemplateInput,
) (domain.ReportTemplate, error) {
	input, err := normalizeReportTemplateInput(input)
	if err != nil {
		return domain.ReportTemplate{}, err
	}
	var template domain.ReportTemplate
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM report_templates WHERE org_id = $1 AND lower(name) = lower($2)
			)
		`, orgID, input.Name).Scan(&exists); err != nil {
			return fmt.Errorf("check template name: %w", err)
		}
		if exists {
			return ErrConflict
		}
		if input.IsDefault {
			if _, err := tx.Exec(ctx, `
				UPDATE report_templates SET is_default = false, updated_at = now()
				WHERE org_id = $1 AND kind = $2 AND is_default
			`, orgID, input.Kind); err != nil {
				return fmt.Errorf("clear default template: %w", err)
			}
		}
		var err error
		template, err = scanReportTemplate(tx.QueryRow(ctx, `
			INSERT INTO report_templates (org_id, name, kind, sections, is_default)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id::text, org_id::text, name, kind, sections, is_default, created_at, updated_at
		`, orgID, input.Name, input.Kind, input.Sections, input.IsDefault))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.template.create", "report_template", template.ID, "", traceID)
	})
	if err != nil {
		return domain.ReportTemplate{}, err
	}
	return template, nil
}

func scanReportTemplate(row pgx.Row) (domain.ReportTemplate, error) {
	var template domain.ReportTemplate
	err := row.Scan(
		&template.ID, &template.OrgID, &template.Name, &template.Kind,
		&template.Sections, &template.IsDefault, &template.CreatedAt, &template.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ReportTemplate{}, ErrNotFound
	}
	if err != nil {
		return domain.ReportTemplate{}, fmt.Errorf("scan report template: %w", err)
	}
	return template, nil
}

func (p *Postgres) UpdateReportTemplate(
	ctx context.Context,
	orgID, templateID, actorID, traceID string,
	input domain.ReportTemplateInput,
) (domain.ReportTemplate, error) {
	input, err := normalizeReportTemplateInput(input)
	if err != nil {
		return domain.ReportTemplate{}, err
	}
	var template domain.ReportTemplate
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM report_templates
				WHERE org_id = $1 AND lower(name) = lower($2) AND id <> $3
			)
		`, orgID, input.Name, templateID).Scan(&exists); err != nil {
			return fmt.Errorf("check template name: %w", err)
		}
		if exists {
			return ErrConflict
		}
		if input.IsDefault {
			if _, err := tx.Exec(ctx, `
				UPDATE report_templates SET is_default = false, updated_at = now()
				WHERE org_id = $1 AND kind = $2 AND is_default AND id <> $3
			`, orgID, input.Kind, templateID); err != nil {
				return fmt.Errorf("clear default template: %w", err)
			}
		}
		var err error
		template, err = scanReportTemplate(tx.QueryRow(ctx, `
			UPDATE report_templates
			SET name = $3, kind = $4, sections = $5, is_default = $6, updated_at = now()
			WHERE org_id = $1 AND id = $2
			RETURNING id::text, org_id::text, name, kind, sections, is_default, created_at, updated_at
		`, orgID, templateID, input.Name, input.Kind, input.Sections, input.IsDefault))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.template.update", "report_template", template.ID, "", traceID)
	})
	if err != nil {
		return domain.ReportTemplate{}, err
	}
	return template, nil
}

func (p *Postgres) DeleteReportTemplate(ctx context.Context, orgID, templateID, actorID, traceID string) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM report_templates WHERE org_id = $1 AND id = $2
		`, orgID, templateID)
		if err != nil {
			return fmt.Errorf("delete report template: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.template.delete", "report_template", templateID, "", traceID)
	})
}

func (p *Postgres) ListReportChannels(ctx context.Context, orgID string) ([]domain.ReportChannel, error) {
	items := make([]domain.ReportChannel, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id::text, org_id::text, name, type, target_url, secret, enabled,
			       last_delivery_at, last_status, last_error, created_at, updated_at
			FROM report_channels
			WHERE org_id = $1
			ORDER BY name ASC
		`, orgID)
		if err != nil {
			return fmt.Errorf("list report channels: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			channel, err := scanReportChannel(rows)
			if err != nil {
				return err
			}
			items = append(items, channel)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return items, nil
}

func scanReportChannel(row pgx.Row) (domain.ReportChannel, error) {
	var channel domain.ReportChannel
	err := row.Scan(
		&channel.ID, &channel.OrgID, &channel.Name, &channel.Type, &channel.TargetURL,
		&channel.Secret, &channel.Enabled, &channel.LastDeliveryAt, &channel.LastStatus,
		&channel.LastError, &channel.CreatedAt, &channel.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ReportChannel{}, ErrNotFound
	}
	if err != nil {
		return domain.ReportChannel{}, fmt.Errorf("scan report channel: %w", err)
	}
	channel.HasSecret = channel.Secret != ""
	return channel, nil
}

const reportChannelColumns = `
	id::text, org_id::text, name, type, target_url, secret, enabled,
	last_delivery_at, last_status, last_error, created_at, updated_at
`

func (p *Postgres) CreateReportChannel(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.ReportChannelInput,
) (domain.ReportChannel, error) {
	input, err := normalizeReportChannelInput(input)
	if err != nil {
		return domain.ReportChannel{}, err
	}
	var channel domain.ReportChannel
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM report_channels WHERE org_id = $1 AND lower(name) = lower($2)
			)
		`, orgID, input.Name).Scan(&exists); err != nil {
			return fmt.Errorf("check channel name: %w", err)
		}
		if exists {
			return ErrConflict
		}
		var err error
		channel, err = scanReportChannel(tx.QueryRow(ctx, `
			INSERT INTO report_channels (org_id, name, type, target_url, secret, enabled)
			VALUES ($1, $2, $3, $4, $5, $6)
			RETURNING `+reportChannelColumns,
			orgID, input.Name, input.Type, input.TargetURL, input.Secret, input.Enabled))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.channel.create", "report_channel", channel.ID, "", traceID)
	})
	if err != nil {
		return domain.ReportChannel{}, err
	}
	return channel, nil
}

func (p *Postgres) UpdateReportChannel(
	ctx context.Context,
	orgID, channelID, actorID, traceID string,
	input domain.ReportChannelInput,
) (domain.ReportChannel, error) {
	input, err := normalizeReportChannelInput(input)
	if err != nil {
		return domain.ReportChannel{}, err
	}
	var channel domain.ReportChannel
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM report_channels
				WHERE org_id = $1 AND lower(name) = lower($2) AND id <> $3
			)
		`, orgID, input.Name, channelID).Scan(&exists); err != nil {
			return fmt.Errorf("check channel name: %w", err)
		}
		if exists {
			return ErrConflict
		}
		var err error
		channel, err = scanReportChannel(tx.QueryRow(ctx, `
			UPDATE report_channels
			SET name = $3, type = $4, target_url = $5,
			    secret = CASE WHEN $6 = '' THEN secret ELSE $6 END,
			    enabled = $7, updated_at = now()
			WHERE org_id = $1 AND id = $2
			RETURNING `+reportChannelColumns,
			orgID, channelID, input.Name, input.Type, input.TargetURL, input.Secret, input.Enabled))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.channel.update", "report_channel", channel.ID, "", traceID)
	})
	if err != nil {
		return domain.ReportChannel{}, err
	}
	return channel, nil
}

func (p *Postgres) DeleteReportChannel(ctx context.Context, orgID, channelID, actorID, traceID string) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM report_channels WHERE org_id = $1 AND id = $2`, orgID, channelID)
		if err != nil {
			return fmt.Errorf("delete report channel: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.channel.delete", "report_channel", channelID, "", traceID)
	})
}

const reportDeliveryColumns = `
	d.id::text, d.org_id::text, d.report_id::text, d.channel_id::text, c.name,
	d.status, d.attempts, d.next_attempt_at, d.last_error, d.sent_at, d.created_at
`

func (p *Postgres) ListReportDeliveries(ctx context.Context, orgID, reportID string) ([]domain.ReportDelivery, error) {
	items := []domain.ReportDelivery{}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM reports WHERE org_id = $1 AND id = $2)
		`, orgID, reportID).Scan(&exists); err != nil {
			return fmt.Errorf("check report: %w", err)
		}
		if !exists {
			return ErrNotFound
		}
		var err error
		items, err = listReportDeliveriesTx(ctx, tx, orgID, reportID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return items, nil
}

func listReportDeliveriesTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, reportID string,
) ([]domain.ReportDelivery, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+reportDeliveryColumns+`
		FROM report_deliveries d
		JOIN report_channels c ON c.id = d.channel_id
		WHERE d.org_id = $1 AND d.report_id = $2
		ORDER BY d.created_at DESC
	`, orgID, reportID)
	if err != nil {
		return nil, fmt.Errorf("list report deliveries: %w", err)
	}
	defer rows.Close()
	items := make([]domain.ReportDelivery, 0)
	for rows.Next() {
		delivery, err := scanReportDelivery(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, delivery)
	}
	return items, rows.Err()
}

func scanReportDelivery(row pgx.Row) (domain.ReportDelivery, error) {
	var delivery domain.ReportDelivery
	err := row.Scan(
		&delivery.ID, &delivery.OrgID, &delivery.ReportID, &delivery.ChannelID,
		&delivery.ChannelName, &delivery.Status, &delivery.Attempts, &delivery.NextAttemptAt,
		&delivery.LastError, &delivery.SentAt, &delivery.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ReportDelivery{}, ErrNotFound
	}
	if err != nil {
		return domain.ReportDelivery{}, fmt.Errorf("scan report delivery: %w", err)
	}
	return delivery, nil
}

func (p *Postgres) CreateReportDelivery(
	ctx context.Context,
	orgID, reportID, channelID, actorID, traceID string,
) (domain.ReportDelivery, error) {
	var delivery domain.ReportDelivery
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var reportExists, enabled bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM reports WHERE org_id = $1 AND id = $2)
		`, orgID, reportID).Scan(&reportExists); err != nil {
			return fmt.Errorf("check report: %w", err)
		}
		if !reportExists {
			return ErrNotFound
		}
		if err := tx.QueryRow(ctx, `
			SELECT enabled FROM report_channels WHERE org_id = $1 AND id = $2
		`, orgID, channelID).Scan(&enabled); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("check channel: %w", err)
		}
		if !enabled {
			return fmt.Errorf("%w: 渠道已停用", ErrValidation)
		}
		var err error
		delivery, err = scanReportDelivery(tx.QueryRow(ctx, `
			INSERT INTO report_deliveries (org_id, report_id, channel_id, status)
			VALUES ($1, $2, $3, 'pending')
			RETURNING id::text, org_id::text, report_id::text, channel_id::text,
			          (SELECT name FROM report_channels WHERE id = $3),
			          status, attempts, next_attempt_at, last_error, sent_at, created_at
		`, orgID, reportID, channelID))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.deliver", "report", reportID, "", traceID)
	})
	if err != nil {
		return domain.ReportDelivery{}, err
	}
	return delivery, nil
}

func (p *Postgres) CreateReportDeliveriesForChannels(
	ctx context.Context,
	orgID, reportID, actorID, traceID string,
) ([]domain.ReportDelivery, error) {
	items := []domain.ReportDelivery{}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM reports WHERE org_id = $1 AND id = $2)
		`, orgID, reportID).Scan(&exists); err != nil {
			return fmt.Errorf("check report: %w", err)
		}
		if !exists {
			return ErrNotFound
		}
		rows, err := tx.Query(ctx, `
			INSERT INTO report_deliveries (org_id, report_id, channel_id, status)
			SELECT $1, $2, c.id, 'pending'
			FROM report_channels c
			WHERE c.org_id = $1 AND c.enabled
			  AND NOT EXISTS (
			      SELECT 1 FROM report_deliveries d
			      WHERE d.report_id = $2 AND d.channel_id = c.id
			  )
			RETURNING id::text, org_id::text, report_id::text, channel_id::text,
			          (SELECT name FROM report_channels WHERE id = channel_id),
			          status, attempts, next_attempt_at, last_error, sent_at, created_at
		`, orgID, reportID)
		if err != nil {
			return fmt.Errorf("create report deliveries: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			delivery, err := scanReportDelivery(rows)
			if err != nil {
				return err
			}
			items = append(items, delivery)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(items) > 0 {
			return insertAudit(ctx, tx, orgID, actorID, "report.deliver", "report", reportID, "", traceID)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return items, nil
}

func (p *Postgres) GetReportSchedule(ctx context.Context, orgID string) (domain.ReportSchedule, error) {
	schedule := defaultReportSchedule(orgID)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			SELECT org_id::text, weekly_enabled, monthly_enabled, timezone, updated_at
			FROM report_schedules WHERE org_id = $1
		`, orgID).Scan(
			&schedule.OrgID, &schedule.WeeklyEnabled, &schedule.MonthlyEnabled,
			&schedule.Timezone, &schedule.UpdatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("get report schedule: %w", err)
		}
		return nil
	})
	if err != nil {
		return domain.ReportSchedule{}, err
	}
	return schedule, nil
}

func (p *Postgres) UpdateReportSchedule(
	ctx context.Context,
	orgID, actorID, traceID string,
	weeklyEnabled, monthlyEnabled bool,
) (domain.ReportSchedule, error) {
	var schedule domain.ReportSchedule
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO report_schedules (org_id, weekly_enabled, monthly_enabled, timezone, updated_at)
			VALUES ($1, $2, $3, 'Asia/Shanghai', now())
			ON CONFLICT (org_id) DO UPDATE SET
				weekly_enabled = EXCLUDED.weekly_enabled,
				monthly_enabled = EXCLUDED.monthly_enabled,
				updated_at = now()
			RETURNING org_id::text, weekly_enabled, monthly_enabled, timezone, updated_at
		`, orgID, weeklyEnabled, monthlyEnabled).Scan(
			&schedule.OrgID, &schedule.WeeklyEnabled, &schedule.MonthlyEnabled,
			&schedule.Timezone, &schedule.UpdatedAt,
		); err != nil {
			return fmt.Errorf("update report schedule: %w", err)
		}
		return insertAudit(ctx, tx, orgID, actorID, "report.settings.update", "report_schedule", orgID, "", traceID)
	})
	if err != nil {
		return domain.ReportSchedule{}, err
	}
	return schedule, nil
}

// ListAllReportSchedules 使用管理员连接跨租户读取汇报设置。
func (p *Postgres) ListAllReportSchedules(ctx context.Context) ([]domain.ReportSchedule, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT org_id::text, weekly_enabled, monthly_enabled, timezone, updated_at
		FROM report_schedules
		ORDER BY org_id
	`)
	if err != nil {
		return nil, fmt.Errorf("list report schedules: %w", err)
	}
	defer rows.Close()
	items := make([]domain.ReportSchedule, 0)
	for rows.Next() {
		var schedule domain.ReportSchedule
		if err := rows.Scan(
			&schedule.OrgID, &schedule.WeeklyEnabled, &schedule.MonthlyEnabled,
			&schedule.Timezone, &schedule.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan report schedule: %w", err)
		}
		items = append(items, schedule)
	}
	return items, rows.Err()
}

// ListPendingReportDeliveries 使用管理员连接跨租户扫描到期投递。
func (p *Postgres) ListPendingReportDeliveries(
	ctx context.Context,
	now time.Time,
	limit int,
) ([]domain.ReportDeliveryJob, error) {
	if limit <= 0 {
		limit = 20
	}
	rows, err := p.pool.Query(ctx, `
		SELECT `+reportDeliveryColumns+`,
		       r.id::text, r.title, r.kind, r.summary, r.period_start, r.period_end, r.period_label,
		       c.id::text, c.org_id::text, c.name, c.type, c.target_url, c.secret, c.enabled,
		       c.last_delivery_at, c.last_status, c.last_error, c.created_at, c.updated_at
		FROM report_deliveries d
		JOIN reports r ON r.id = d.report_id
		JOIN report_channels c ON c.id = d.channel_id
		WHERE d.status IN ('pending', 'failed')
		  AND d.attempts < $3
		  AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= $1)
		  AND c.enabled
		ORDER BY d.created_at ASC
		LIMIT $2
	`, now, limit, domain.ReportMaxAttempts)
	if err != nil {
		return nil, fmt.Errorf("list pending report deliveries: %w", err)
	}
	defer rows.Close()
	jobs := make([]domain.ReportDeliveryJob, 0)
	for rows.Next() {
		var (
			delivery domain.ReportDelivery
			channel  domain.ReportChannel
			job      domain.ReportDeliveryJob
		)
		if err := rows.Scan(
			&delivery.ID, &delivery.OrgID, &delivery.ReportID, &delivery.ChannelID,
			&delivery.ChannelName, &delivery.Status, &delivery.Attempts, &delivery.NextAttemptAt,
			&delivery.LastError, &delivery.SentAt, &delivery.CreatedAt,
			&job.ReportID, &job.Title, &job.Kind, &job.Summary,
			&job.Period.Start, &job.Period.End, &job.Period.Label,
			&channel.ID, &channel.OrgID, &channel.Name, &channel.Type, &channel.TargetURL,
			&channel.Secret, &channel.Enabled, &channel.LastDeliveryAt, &channel.LastStatus,
			&channel.LastError, &channel.CreatedAt, &channel.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan report delivery job: %w", err)
		}
		job.Delivery = delivery
		job.Channel = channel
		job.Period.Kind = job.Kind
		jobs = append(jobs, job)
	}
	return jobs, rows.Err()
}

func (p *Postgres) ClaimReportDelivery(
	ctx context.Context,
	orgID, deliveryID string,
	now time.Time,
) (bool, error) {
	var claimed bool
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			UPDATE report_deliveries
			SET attempts = attempts + 1,
			    next_attempt_at = $2::timestamptz + interval '1 minute'
			WHERE org_id = $1 AND id = $3
			  AND status IN ('pending', 'failed') AND attempts < $4
			RETURNING id
		`, orgID, now, deliveryID, domain.ReportMaxAttempts)
		if err != nil {
			return fmt.Errorf("claim report delivery: %w", err)
		}
		defer rows.Close()
		claimed = rows.Next()
		return rows.Err()
	})
	if err != nil {
		return false, err
	}
	return claimed, nil
}

func (p *Postgres) FinishReportDelivery(
	ctx context.Context,
	orgID, deliveryID, status, lastError string,
) error {
	if status != domain.ReportDeliverySent && status != domain.ReportDeliveryFailed {
		return fmt.Errorf("%w: 投递状态无效", ErrValidation)
	}
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE report_deliveries
			SET status = $3,
			    last_error = $4,
			    sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END,
			    next_attempt_at = CASE
			        WHEN $3 = 'sent' THEN NULL
			        WHEN attempts >= $5 THEN NULL
			        ELSE now() + make_interval(mins => attempts * 3)
			    END
			WHERE org_id = $1 AND id = $2
		`, orgID, deliveryID, status, lastError, domain.ReportMaxAttempts)
		if err != nil {
			return fmt.Errorf("finish report delivery: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		if _, err := tx.Exec(ctx, `
			UPDATE report_channels c
			SET last_delivery_at = now(),
			    last_status = CASE WHEN $2 = 'sent' THEN 200 ELSE 0 END,
			    last_error = $3,
			    updated_at = now()
			FROM report_deliveries d
			WHERE d.id = $1 AND d.channel_id = c.id
		`, deliveryID, status, lastError); err != nil {
			return fmt.Errorf("update report channel status: %w", err)
		}
		return nil
	})
}
