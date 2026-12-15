package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const browserSessionColumns = `
	id, device_id, COALESCE(task_id::text, ''), created_by, status, cdp_endpoint,
	ws_url, current_url, title, viewport, COALESCE(takeover_by::text, ''),
	takeover_at, closed_at, created_at, updated_at`

type browserSessionScanner interface {
	Scan(dest ...any) error
}

func scanBrowserSession(row browserSessionScanner) (domain.BrowserSession, error) {
	var session domain.BrowserSession
	var viewport []byte
	err := row.Scan(
		&session.ID, &session.DeviceID, &session.TaskID, &session.CreatedBy, &session.Status,
		&session.CDPEndpoint, &session.WSURL, &session.CurrentURL, &session.Title, &viewport,
		&session.TakeoverBy, &session.TakeoverAt, &session.ClosedAt,
		&session.CreatedAt, &session.UpdatedAt,
	)
	if err != nil {
		return domain.BrowserSession{}, err
	}
	session.Viewport = viewport
	return session, nil
}

// CreateBrowserSession 只在设备处于 active 时允许开新会话。
func (p *Postgres) CreateBrowserSession(
	ctx context.Context,
	orgID, userID string,
	input domain.BrowserSessionInput,
) (domain.BrowserSession, error) {
	var session domain.BrowserSession
	viewport := input.Viewport
	if len(viewport) == 0 {
		viewport = []byte(`{}`)
	}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `
			INSERT INTO browser_sessions (org_id, device_id, task_id, created_by, status, current_url, viewport)
			SELECT $1, d.id, NULLIF($3, '')::uuid, $2, 'creating', $4, $5::jsonb
			FROM workbuddy_devices d
			WHERE d.id = $6 AND d.org_id = $1 AND d.status = 'active'
			RETURNING `+browserSessionColumns,
			orgID, userID, input.TaskID, input.CurrentURL, string(viewport), input.DeviceID,
		)
		created, err := scanBrowserSession(row)
		if err != nil {
			return err
		}
		session = created
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BrowserSession{}, ErrNotFound
	}
	if err != nil {
		return domain.BrowserSession{}, fmt.Errorf("create browser session: %w", err)
	}
	session.OrgID = orgID
	return session, nil
}

// ListBrowserSessions 返回租户会话，deviceID 为空表示全部设备。
func (p *Postgres) ListBrowserSessions(
	ctx context.Context,
	orgID, deviceID string,
	limit int,
) ([]domain.BrowserSession, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	items := make([]domain.BrowserSession, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+browserSessionColumns+`
			FROM browser_sessions
			WHERE org_id = $1 AND ($2 = '' OR device_id::text = $2)
			ORDER BY created_at DESC
			LIMIT $3
		`, orgID, deviceID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			session, err := scanBrowserSession(rows)
			if err != nil {
				return err
			}
			session.OrgID = orgID
			items = append(items, session)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list browser sessions: %w", err)
	}
	return items, nil
}

// GetBrowserSession 读取单个会话。
func (p *Postgres) GetBrowserSession(
	ctx context.Context,
	orgID, sessionID string,
) (domain.BrowserSession, error) {
	var session domain.BrowserSession
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `
			SELECT `+browserSessionColumns+`
			FROM browser_sessions
			WHERE id = $1 AND org_id = $2
		`, sessionID, orgID)
		found, err := scanBrowserSession(row)
		if err != nil {
			return err
		}
		session = found
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BrowserSession{}, ErrNotFound
	}
	if err != nil {
		return domain.BrowserSession{}, fmt.Errorf("get browser session: %w", err)
	}
	session.OrgID = orgID
	return session, nil
}

// ReportBrowserSession 设备上报 CDP 端点与页面状态。
// 真人接管期间忽略设备上报的 active/paused，避免把接管状态覆盖掉。
func (p *Postgres) ReportBrowserSession(
	ctx context.Context,
	orgID, deviceID, sessionID string,
	report domain.BrowserSessionReport,
) (domain.BrowserSession, error) {
	switch report.Status {
	case "", domain.BrowserSessionActive, domain.BrowserSessionPaused, domain.BrowserSessionClosed:
	default:
		return domain.BrowserSession{}, ErrValidation
	}
	var session domain.BrowserSession
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `
			UPDATE browser_sessions
			SET status = CASE
			        WHEN $3 = '' THEN status
			        WHEN status = 'taken_over' AND $3 <> 'closed' THEN status
			        ELSE $3
			    END,
			    cdp_endpoint = CASE WHEN $4 = '' THEN cdp_endpoint ELSE $4 END,
			    ws_url = CASE WHEN $5 = '' THEN ws_url ELSE $5 END,
			    current_url = CASE WHEN $6 = '' THEN current_url ELSE $6 END,
			    title = CASE WHEN $7 = '' THEN title ELSE $7 END,
			    viewport = CASE WHEN $8::jsonb = '{}'::jsonb THEN viewport ELSE $8::jsonb END,
			    takeover_by = CASE WHEN $3 = 'closed' THEN NULL ELSE takeover_by END,
			    takeover_at = CASE WHEN $3 = 'closed' THEN NULL ELSE takeover_at END,
			    closed_at = CASE WHEN $3 = 'closed' THEN COALESCE(closed_at, now()) ELSE closed_at END,
			    updated_at = now()
			WHERE id = $1 AND org_id = $2 AND device_id = $9::uuid AND status <> 'closed'
			RETURNING `+browserSessionColumns,
			sessionID, orgID, report.Status, report.CDPEndpoint, report.WSURL,
			report.CurrentURL, report.Title, browserViewportParam(report.Viewport), deviceID,
		)
		updated, err := scanBrowserSession(row)
		if err != nil {
			return err
		}
		session = updated
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BrowserSession{}, ErrNotFound
	}
	if err != nil {
		return domain.BrowserSession{}, fmt.Errorf("report browser session: %w", err)
	}
	session.OrgID = orgID
	return session, nil
}

// browserViewportParam 把空视口归一化成 {}，便于 SQL 里判断是否需要覆盖。
func browserViewportParam(raw []byte) string {
	if len(raw) == 0 {
		return "{}"
	}
	return string(raw)
}

// TakeoverBrowserSession 真人接管或释放会话。
func (p *Postgres) TakeoverBrowserSession(
	ctx context.Context,
	orgID, sessionID, actorID string,
	takeover bool,
) (domain.BrowserSession, error) {
	var session domain.BrowserSession
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		query := `
			UPDATE browser_sessions
			SET status = 'taken_over', takeover_by = $3::uuid, takeover_at = now(), updated_at = now()
			WHERE id = $1 AND org_id = $2 AND status NOT IN ('taken_over', 'closed')
			RETURNING ` + browserSessionColumns
		args := []any{sessionID, orgID, actorID}
		if !takeover {
			query = `
			UPDATE browser_sessions
			SET status = 'active', takeover_by = NULL, takeover_at = NULL, updated_at = now()
			WHERE id = $1 AND org_id = $2 AND status = 'taken_over'
			RETURNING ` + browserSessionColumns
			args = []any{sessionID, orgID}
		}
		row := tx.QueryRow(ctx, query, args...)
		updated, err := scanBrowserSession(row)
		if errors.Is(err, pgx.ErrNoRows) {
			// 状态已符合目标：接管请求幂等返回当前会话。
			row = tx.QueryRow(ctx, `
				SELECT `+browserSessionColumns+`
				FROM browser_sessions
				WHERE id = $1 AND org_id = $2
			`, sessionID, orgID)
			existing, scanErr := scanBrowserSession(row)
			if scanErr != nil {
				return scanErr
			}
			session = existing
			return nil
		}
		if err != nil {
			return err
		}
		session = updated
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BrowserSession{}, ErrNotFound
	}
	if err != nil {
		return domain.BrowserSession{}, fmt.Errorf("takeover browser session: %w", err)
	}
	if domain.IsTerminalBrowserSession(session.Status) {
		return domain.BrowserSession{}, ErrConflict
	}
	session.OrgID = orgID
	return session, nil
}

// CloseBrowserSession 关闭会话并落审计；重复关闭保持幂等。
func (p *Postgres) CloseBrowserSession(
	ctx context.Context,
	orgID, sessionID, actorID, traceID, ip string,
) (domain.BrowserSession, error) {
	var session domain.BrowserSession
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `
			UPDATE browser_sessions
			SET status = 'closed', takeover_by = NULL, takeover_at = NULL,
			    closed_at = COALESCE(closed_at, now()), updated_at = now()
			WHERE id = $1 AND org_id = $2
			RETURNING `+browserSessionColumns,
			sessionID, orgID,
		)
		closed, err := scanBrowserSession(row)
		if err != nil {
			return err
		}
		session = closed
		return insertAuditWithIP(
			ctx, tx, orgID, actorID, "browser.session.close", "browser_session", sessionID, "", traceID, ip,
		)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.BrowserSession{}, ErrNotFound
	}
	if err != nil {
		return domain.BrowserSession{}, fmt.Errorf("close browser session: %w", err)
	}
	session.OrgID = orgID
	return session, nil
}
