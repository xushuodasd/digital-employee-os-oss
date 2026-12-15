package store

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/workspace"
	"github.com/jackc/pgx/v5"
)

var _ workspace.EngineLockStore = (*Postgres)(nil)

const (
	// engineLockApplicationName identifies dedicated lock connections in
	// pg_stat_activity.
	engineLockApplicationName = "deos-engine-lock"
	// workspaceEngineLockTimeout bounds unlock and connection close so release
	// cannot hang an engine run teardown.
	workspaceEngineLockTimeout = 8 * time.Second
)

// TryWorkspaceEngineLock takes a session-level advisory lock keyed by the
// tenant and workspace. The lock lives on a dedicated connection outside the
// pool because it is held for the whole engine run; checking it out of the
// shared pool would starve ordinary queries. A second caller gets
// acquired=false instead of blocking.
func (p *Postgres) TryWorkspaceEngineLock(
	ctx context.Context, orgID, workspaceID string,
) (func(), bool, error) {
	if p == nil || p.pool == nil {
		return nil, false, errors.New("postgres store is not configured")
	}
	// Copy deep-copies RuntimeParams, so the application name is added to a
	// private configuration rather than the shared pool's.
	connConfig := p.pool.Config().ConnConfig.Copy()
	if connConfig.RuntimeParams == nil {
		connConfig.RuntimeParams = make(map[string]string)
	}
	connConfig.RuntimeParams["application_name"] = engineLockApplicationName

	conn, err := pgx.ConnectConfig(ctx, connConfig)
	if err != nil {
		return nil, false, fmt.Errorf("connect workspace engine lock: %w", err)
	}
	key := orgID + ":" + workspaceID
	var acquired bool
	if err := conn.QueryRow(ctx,
		`SELECT pg_try_advisory_lock(hashtextextended($1, 0))`, key,
	).Scan(&acquired); err != nil {
		closeWorkspaceEngineLockConn(ctx, conn)
		return nil, false, fmt.Errorf("take workspace engine lock: %w", err)
	}
	if !acquired {
		closeWorkspaceEngineLockConn(ctx, conn)
		return nil, false, nil
	}
	var once sync.Once
	release := func() {
		once.Do(func() {
			releaseCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), workspaceEngineLockTimeout)
			defer cancel()
			_, _ = conn.Exec(releaseCtx, `SELECT pg_advisory_unlock(hashtextextended($1, 0))`, key)
			_ = conn.Close(releaseCtx)
		})
	}
	return release, true, nil
}

func closeWorkspaceEngineLockConn(ctx context.Context, conn *pgx.Conn) {
	closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), workspaceEngineLockTimeout)
	defer cancel()
	_ = conn.Close(closeCtx)
}
