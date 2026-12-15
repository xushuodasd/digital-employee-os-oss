package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

type workBuddyTaskScanner interface {
	Scan(dest ...any) error
}

func scanWorkBuddyTask(row workBuddyTaskScanner) (domain.WorkBuddyTask, error) {
	var task domain.WorkBuddyTask
	var input, result []byte
	err := row.Scan(
		&task.ID, &task.DeviceID, &task.CreatedBy, &task.Kind, &task.Status,
		&input, &result, &task.ErrorMessage, &task.Attempts,
		&task.LeaseUntil, &task.StartedAt, &task.FinishedAt, &task.CreatedAt, &task.UpdatedAt,
	)
	if err != nil {
		return domain.WorkBuddyTask{}, err
	}
	task.Input = input
	task.Result = result
	return task, nil
}

const workBuddyTaskColumns = `
	id, device_id, created_by, kind, status, input, result, error_message,
	attempts, lease_until, started_at, finished_at, created_at, updated_at`

// CreateWorkBuddyPairingCode 只在租户上下文内写入配对码哈希。
func (p *Postgres) CreateWorkBuddyPairingCode(
	ctx context.Context,
	orgID, userID, codeHash string,
	expiresAt time.Time,
) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO workbuddy_pairing_codes (code_hash, org_id, user_id, expires_at)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (code_hash) DO NOTHING
		`, codeHash, orgID, userID, expiresAt)
		if err != nil {
			return fmt.Errorf("create workbuddy pairing code: %w", err)
		}
		return nil
	})
}

// ConsumeWorkBuddyPairingCode 通过 SECURITY DEFINER 函数原子消费配对码并创建设备。
func (p *Postgres) ConsumeWorkBuddyPairingCode(
	ctx context.Context,
	input domain.WorkBuddyPairInput,
) (domain.WorkBuddyDevice, error) {
	var deviceID, orgID, userID string
	capabilities := string(input.Capabilities)
	if capabilities == "" {
		capabilities = "{}"
	}
	err := p.pool.QueryRow(ctx, `
		SELECT device_id, org_id, user_id
		FROM deos_consume_workbuddy_pairing_code($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
	`,
		input.CodeHash, input.Name, input.Platform, input.AppVersion, input.Fingerprint,
		capabilities, input.TokenHash, input.TokenPrefix,
	).Scan(&deviceID, &orgID, &userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyDevice{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyDevice{}, fmt.Errorf("consume workbuddy pairing code: %w", err)
	}
	return p.listWorkBuddyDevicesByID(ctx, orgID, deviceID)
}

func (p *Postgres) listWorkBuddyDevicesByID(
	ctx context.Context,
	orgID, deviceID string,
) (domain.WorkBuddyDevice, error) {
	var device domain.WorkBuddyDevice
	var capabilities []byte
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT id, user_id, name, platform, app_version, fingerprint, status,
			       capabilities, last_seen_at, paired_at, revoked_at, created_at
			FROM workbuddy_devices
			WHERE id = $1 AND org_id = $2
		`, deviceID, orgID).Scan(
			&device.ID, &device.UserID, &device.Name, &device.Platform, &device.AppVersion,
			&device.Fingerprint, &device.Status, &capabilities, &device.LastSeenAt,
			&device.PairedAt, &device.RevokedAt, &device.CreatedAt,
		)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyDevice{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyDevice{}, fmt.Errorf("get workbuddy device: %w", err)
	}
	device.OrgID = orgID
	device.Capabilities = capabilities
	return device, nil
}

// ResolveWorkBuddyDevice 在无租户上下文时按令牌哈希解析设备。
func (p *Postgres) ResolveWorkBuddyDevice(
	ctx context.Context,
	tokenHash string,
) (domain.WorkBuddyDevicePrincipal, error) {
	var principal domain.WorkBuddyDevicePrincipal
	err := p.pool.QueryRow(ctx, `
		SELECT device_id, org_id, user_id FROM deos_resolve_workbuddy_device($1)
	`, tokenHash).Scan(&principal.DeviceID, &principal.OrgID, &principal.UserID)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyDevicePrincipal{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyDevicePrincipal{}, fmt.Errorf("resolve workbuddy device: %w", err)
	}
	return principal, nil
}

// ListWorkBuddyDevices 返回租户设备列表。
func (p *Postgres) ListWorkBuddyDevices(ctx context.Context, orgID string) ([]domain.WorkBuddyDevice, error) {
	items := make([]domain.WorkBuddyDevice, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, user_id, name, platform, app_version, fingerprint, status,
			       capabilities, last_seen_at, paired_at, revoked_at, created_at
			FROM workbuddy_devices
			WHERE org_id = $1
			ORDER BY created_at DESC
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var device domain.WorkBuddyDevice
			var capabilities []byte
			if err := rows.Scan(
				&device.ID, &device.UserID, &device.Name, &device.Platform, &device.AppVersion,
				&device.Fingerprint, &device.Status, &capabilities, &device.LastSeenAt,
				&device.PairedAt, &device.RevokedAt, &device.CreatedAt,
			); err != nil {
				return err
			}
			device.OrgID = orgID
			device.Capabilities = capabilities
			items = append(items, device)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list workbuddy devices: %w", err)
	}
	return items, nil
}

// RevokeWorkBuddyDevice 撤销设备；重复撤销保持幂等。
func (p *Postgres) RevokeWorkBuddyDevice(
	ctx context.Context,
	orgID, deviceID, actorID, traceID string,
) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE workbuddy_devices
			SET status = 'revoked', revoked_at = COALESCE(revoked_at, now())
			WHERE id = $1 AND org_id = $2
		`, deviceID, orgID)
		if err != nil {
			return fmt.Errorf("revoke workbuddy device: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// UpdateWorkBuddyCapabilities 覆盖设备能力清单与客户端版本。
func (p *Postgres) UpdateWorkBuddyCapabilities(
	ctx context.Context,
	orgID, deviceID, appVersion string,
	capabilities json.RawMessage,
) (domain.WorkBuddyDevice, error) {
	var device domain.WorkBuddyDevice
	var stored []byte
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			UPDATE workbuddy_devices
			SET app_version = CASE WHEN $3 = '' THEN app_version ELSE $3 END,
			    capabilities = COALESCE($4::jsonb, capabilities),
			    last_seen_at = now()
			WHERE id = $1 AND org_id = $2 AND status = 'active'
			RETURNING id, user_id, name, platform, app_version, fingerprint, status,
			          capabilities, last_seen_at, paired_at, revoked_at, created_at
		`, deviceID, orgID, appVersion, string(capabilities)).Scan(
			&device.ID, &device.UserID, &device.Name, &device.Platform, &device.AppVersion,
			&device.Fingerprint, &device.Status, &stored, &device.LastSeenAt,
			&device.PairedAt, &device.RevokedAt, &device.CreatedAt,
		)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyDevice{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyDevice{}, fmt.Errorf("update workbuddy capabilities: %w", err)
	}
	device.OrgID = orgID
	device.Capabilities = stored
	return device, nil
}

// HeartbeatWorkBuddyDevice 刷新在线时间并返回队列统计。
func (p *Postgres) HeartbeatWorkBuddyDevice(
	ctx context.Context,
	orgID, deviceID string,
) (domain.WorkBuddyHeartbeat, error) {
	var result domain.WorkBuddyHeartbeat
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE workbuddy_devices
			SET last_seen_at = now()
			WHERE id = $1 AND org_id = $2 AND status = 'active'
			RETURNING last_seen_at
		`, deviceID, orgID).Scan(&result.LastSeenAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			SELECT count(*) FILTER (WHERE status = 'queued'),
			       count(*) FILTER (WHERE status = 'running')
			FROM workbuddy_tasks
			WHERE org_id = $1 AND device_id = $2
		`, orgID, deviceID).Scan(&result.QueuedTasks, &result.RunningTasks)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.WorkBuddyHeartbeat{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyHeartbeat{}, fmt.Errorf("workbuddy heartbeat: %w", err)
	}
	result.ServerTime = time.Now().UTC()
	result.HeartbeatSeconds = 30
	return result, nil
}

// CreateWorkBuddyTask 只允许向本租户在线设备下发任务。
func (p *Postgres) CreateWorkBuddyTask(
	ctx context.Context,
	orgID, userID string,
	input domain.WorkBuddyTaskInput,
) (domain.WorkBuddyTask, error) {
	var task domain.WorkBuddyTask
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `
			INSERT INTO workbuddy_tasks (org_id, device_id, created_by, kind, status, input)
			SELECT $1, d.id, $2, $3, 'queued', $4::jsonb
			FROM workbuddy_devices d
			WHERE d.id = $5 AND d.org_id = $1 AND d.status = 'active'
			RETURNING `+workBuddyTaskColumns,
			orgID, userID, input.Kind, string(input.Input), input.DeviceID,
		)
		var scanErr error
		task, scanErr = scanWorkBuddyTask(row)
		return scanErr
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyTask{}, fmt.Errorf("create workbuddy task: %w", err)
	}
	task.OrgID = orgID
	return task, nil
}

// ListWorkBuddyTasks 返回租户最近任务。
func (p *Postgres) ListWorkBuddyTasks(ctx context.Context, orgID string, limit int) ([]domain.WorkBuddyTask, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	items := make([]domain.WorkBuddyTask, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+workBuddyTaskColumns+`
			FROM workbuddy_tasks
			WHERE org_id = $1
			ORDER BY created_at DESC
			LIMIT $2
		`, orgID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			task, err := scanWorkBuddyTask(rows)
			if err != nil {
				return err
			}
			task.OrgID = orgID
			items = append(items, task)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list workbuddy tasks: %w", err)
	}
	return items, nil
}

// GetWorkBuddyTask 读取单个任务。
func (p *Postgres) GetWorkBuddyTask(ctx context.Context, orgID, taskID string) (domain.WorkBuddyTask, error) {
	var task domain.WorkBuddyTask
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var scanErr error
		task, scanErr = scanWorkBuddyTask(tx.QueryRow(ctx, `
			SELECT `+workBuddyTaskColumns+`
			FROM workbuddy_tasks
			WHERE id = $1 AND org_id = $2
		`, taskID, orgID))
		return scanErr
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyTask{}, fmt.Errorf("get workbuddy task: %w", err)
	}
	task.OrgID = orgID
	return task, nil
}

// LeaseWorkBuddyTask 先退回过期租约，再领取最早的一条排队任务。
func (p *Postgres) LeaseWorkBuddyTask(
	ctx context.Context,
	orgID, deviceID string,
	leaseFor time.Duration,
) (domain.WorkBuddyTask, bool, error) {
	var task domain.WorkBuddyTask
	found := false
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			UPDATE workbuddy_tasks
			SET status = 'queued', lease_until = NULL, updated_at = now()
			WHERE org_id = $1 AND device_id = $2
			  AND status = 'running' AND lease_until IS NOT NULL AND lease_until < now()
		`, orgID, deviceID); err != nil {
			return err
		}
		var scanErr error
		task, scanErr = scanWorkBuddyTask(tx.QueryRow(ctx, `
			UPDATE workbuddy_tasks
			SET status = 'running',
			    attempts = attempts + 1,
			    lease_until = now() + make_interval(secs => $3),
			    started_at = COALESCE(started_at, now()),
			    updated_at = now()
			WHERE id = (
				SELECT id FROM workbuddy_tasks
				WHERE org_id = $1 AND device_id = $2 AND status = 'queued'
				ORDER BY created_at ASC
				LIMIT 1
				FOR UPDATE SKIP LOCKED
			)
			RETURNING `+workBuddyTaskColumns,
			orgID, deviceID, leaseFor.Seconds(),
		))
		if errors.Is(scanErr, pgx.ErrNoRows) {
			return nil
		}
		if scanErr != nil {
			return scanErr
		}
		found = true
		return nil
	})
	if err != nil {
		return domain.WorkBuddyTask{}, false, fmt.Errorf("lease workbuddy task: %w", err)
	}
	if !found {
		return domain.WorkBuddyTask{}, false, nil
	}
	task.OrgID = orgID
	return task, true, nil
}

// AppendWorkBuddyTaskEvents 按 (task_id, seq) 幂等写入事件。
func (p *Postgres) AppendWorkBuddyTaskEvents(
	ctx context.Context,
	orgID, deviceID, taskID string,
	events []domain.WorkBuddyTaskEventInput,
) (int64, int, error) {
	var lastSeq int64
	added := 0
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM workbuddy_tasks
				WHERE id = $1 AND org_id = $2 AND device_id = $3
			)
		`, taskID, orgID, deviceID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		for _, event := range events {
			if event.Seq > lastSeq {
				lastSeq = event.Seq
			}
			tag, err := tx.Exec(ctx, `
				INSERT INTO workbuddy_task_events (org_id, task_id, device_id, seq, type, data)
				VALUES ($1, $2, $3, $4, $5, $6::jsonb)
				ON CONFLICT (task_id, seq) DO NOTHING
			`, orgID, taskID, deviceID, event.Seq, event.Type, string(event.Data))
			if err != nil {
				return err
			}
			added += int(tag.RowsAffected())
		}
		_, err := tx.Exec(ctx, `
			UPDATE workbuddy_tasks SET updated_at = now()
			WHERE id = $1 AND org_id = $2
		`, taskID, orgID)
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return 0, 0, ErrNotFound
	}
	if err != nil {
		return 0, 0, fmt.Errorf("append workbuddy task events: %w", err)
	}
	return lastSeq, added, nil
}

// CompleteWorkBuddyTask 写入终态；重复回写返回当前记录。
func (p *Postgres) CompleteWorkBuddyTask(
	ctx context.Context,
	orgID, deviceID, taskID, status, errorMessage string,
	result json.RawMessage,
) (domain.WorkBuddyTask, error) {
	var task domain.WorkBuddyTask
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var current string
		err := tx.QueryRow(ctx, `
			SELECT status FROM workbuddy_tasks
			WHERE id = $1 AND org_id = $2 AND device_id = $3
			FOR UPDATE
		`, taskID, orgID, deviceID).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if domain.IsTerminalWorkBuddyTask(current) {
			var scanErr error
			task, scanErr = scanWorkBuddyTask(tx.QueryRow(ctx, `
				SELECT `+workBuddyTaskColumns+`
				FROM workbuddy_tasks WHERE id = $1 AND org_id = $2
			`, taskID, orgID))
			return scanErr
		}
		task, err = scanWorkBuddyTask(tx.QueryRow(ctx, `
			UPDATE workbuddy_tasks
			SET status = $4,
			    error_message = $5,
			    result = CASE WHEN $6::jsonb IS NULL THEN result ELSE $6::jsonb END,
			    lease_until = NULL,
			    finished_at = now(),
			    updated_at = now()
			WHERE id = $1 AND org_id = $2 AND device_id = $3
			RETURNING `+workBuddyTaskColumns,
			taskID, orgID, deviceID, status, errorMessage, nullableJSON(result),
		))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkBuddyTask{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkBuddyTask{}, fmt.Errorf("complete workbuddy task: %w", err)
	}
	task.OrgID = orgID
	return task, nil
}

func nullableJSON(value json.RawMessage) any {
	if len(value) == 0 {
		return nil
	}
	return string(value)
}

// ListWorkBuddyTaskEvents 支持断线重连后按 afterSeq 续传。
func (p *Postgres) ListWorkBuddyTaskEvents(
	ctx context.Context,
	orgID, taskID string,
	afterSeq int64,
	limit int,
) ([]domain.WorkBuddyTaskEvent, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	items := make([]domain.WorkBuddyTaskEvent, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT seq, type, data, created_at
			FROM workbuddy_task_events
			WHERE org_id = $1 AND task_id = $2 AND seq > $3
			ORDER BY seq ASC
			LIMIT $4
		`, orgID, taskID, afterSeq, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var event domain.WorkBuddyTaskEvent
			var data []byte
			if err := rows.Scan(&event.Seq, &event.Type, &data, &event.CreatedAt); err != nil {
				return err
			}
			event.Data = data
			items = append(items, event)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list workbuddy task events: %w", err)
	}
	return items, nil
}
