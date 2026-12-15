package store

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const otherTenantWorkspaceUserID = "00000000-0000-0000-0000-000000000011"

func TestMemoryTeamWorkspaceLastOwner(t *testing.T) {
	testTeamWorkspaceLastOwner(t, NewMemory())
}

func TestPostgresTeamWorkspaceLastOwner(t *testing.T) {
	st, _, _ := setupPostgres(t)
	testTeamWorkspaceLastOwner(t, st)
}

// teamWorkspaceLastOwnerStore 只声明断言用到的方法，避免测试辅助函数
// 依赖完整 Store 接口。
type teamWorkspaceLastOwnerStore interface {
	EnsureTeamWorkspace(
		ctx context.Context,
		orgID, actorUserID, runtimeProfileID string,
	) (domain.Workspace, bool, error)
	AddWorkspaceMember(
		ctx context.Context,
		orgID, workspaceID, actorUserID, userID, role string,
	) (domain.WorkspaceMembership, error)
	RemoveWorkspaceMember(
		ctx context.Context,
		orgID, workspaceID, actorUserID, userID string,
	) error
	ListWorkspaceMembers(
		ctx context.Context,
		orgID, workspaceID string,
	) ([]domain.WorkspaceMembership, error)
}

func testTeamWorkspaceLastOwner(t *testing.T, st teamWorkspaceLastOwnerStore) {
	t.Helper()
	ctx := t.Context()
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}

	owner, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testUserID, domain.WorkspaceMemberRoleOwner)
	if err != nil || owner.Role != domain.WorkspaceMemberRoleOwner {
		t.Fatalf("retain sole owner = %+v, %v", owner, err)
	}
	if _, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testUserID, ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("demote sole owner using default role = %v, want conflict", err)
	}
	if err := st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testUserID); !errors.Is(err, ErrConflict) {
		t.Fatalf("remove sole owner = %v, want conflict", err)
	}
	if _, err := st.AddWorkspaceMember(ctx, testOtherOrg, ws.ID, testUserID, testUserID, domain.WorkspaceMemberRoleMember); !errors.Is(err, ErrNotFound) {
		t.Fatalf("demote from another tenant = %v, want not found", err)
	}
	if err := st.RemoveWorkspaceMember(ctx, testOtherOrg, ws.ID, testUserID, testUserID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("remove from another tenant = %v, want not found", err)
	}
	if _, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, otherTenantWorkspaceUserID, domain.WorkspaceMemberRoleOwner); !errors.Is(err, ErrNotFound) {
		t.Fatalf("grant foreign owner = %v, want not found", err)
	}
	member, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testViewerID, domain.WorkspaceMemberRoleMember)
	if err != nil {
		t.Fatalf("add ordinary member: %v", err)
	}
	if _, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testViewerID, testViewerID, domain.WorkspaceMemberRoleOwner); !errors.Is(err, ErrForbidden) {
		t.Fatalf("member promoting self = %v, want forbidden", err)
	}
	promoted, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testViewerID, domain.WorkspaceMemberRoleOwner)
	if err != nil || promoted.Role != domain.WorkspaceMemberRoleOwner || !promoted.CreatedAt.Equal(member.CreatedAt) {
		t.Fatalf("promote existing member = %+v, %v", promoted, err)
	}
	demoted, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testUserID, domain.WorkspaceMemberRoleMember)
	if err != nil || demoted.Role != domain.WorkspaceMemberRoleMember || !demoted.CreatedAt.Equal(owner.CreatedAt) {
		t.Fatalf("demote with another owner present = %+v, %v", demoted, err)
	}
	if err := st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testViewerID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("remove by demoted member = %v, want forbidden", err)
	}
	if err := st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, testViewerID, testUserID); err != nil {
		t.Fatalf("remaining owner removes demoted member: %v", err)
	}
	if err := st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, testViewerID, testUserID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("remove absent member = %v, want not found", err)
	}
	remaining, err := st.ListWorkspaceMembers(ctx, testOrgID, ws.ID)
	if err != nil || len(remaining) != 1 || remaining[0].UserID != promoted.UserID || remaining[0].Role != promoted.Role {
		t.Fatalf("members = %+v, %v, want only promoted owner %+v", remaining, err, promoted)
	}
}

func TestPostgresTeamWorkspaceLegacyForeignOwner(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	for _, change := range []string{"demote", "remove"} {
		t.Run(change, func(t *testing.T) {
			ctx := t.Context()
			ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
			if err != nil {
				t.Fatal(err)
			}
			err = db.WithTenant(ctx, pool, testOrgID, func(tx pgx.Tx) error {
				// Legacy membership data can reference a user of a different tenant.
				_, err := tx.Exec(ctx, `
					INSERT INTO workspace_memberships (org_id, workspace_id, user_id, role)
					VALUES ($1, $2, $3, 'owner')
				`, testOrgID, ws.ID, otherTenantWorkspaceUserID)
				return err
			})
			if err != nil {
				t.Fatalf("seed legacy membership: %v", err)
			}
			if _, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, otherTenantWorkspaceUserID, testUserID, domain.WorkspaceMemberRoleOwner); !errors.Is(err, ErrForbidden) {
				t.Errorf("legacy foreign owner manages the workspace = %v, want forbidden", err)
			}
			if change == "demote" {
				_, err = st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testUserID, domain.WorkspaceMemberRoleMember)
			} else {
				err = st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testUserID)
			}
			if !errors.Is(err, ErrConflict) {
				t.Fatalf("%s sole owner in the tenant = %v, want conflict", change, err)
			}
			if err := st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, otherTenantWorkspaceUserID); err != nil {
				t.Fatalf("remove legacy foreign owner = %v", err)
			}
		})
	}
}

func TestPostgresTeamWorkspaceConcurrentOwnerChanges(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	for _, tc := range []struct {
		name                      string
		demoteFirst, demoteSecond bool
	}{
		{name: "two removals"},
		{name: "two demotions", demoteFirst: true, demoteSecond: true},
		{name: "demotion and removal", demoteFirst: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testViewerID, domain.WorkspaceMemberRoleOwner); err != nil {
				t.Fatal(err)
			}
			results := make(chan error, 2)
			change := func(actor, target string, demote bool) {
				if demote {
					_, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, actor, target, domain.WorkspaceMemberRoleMember)
					results <- err
					return
				}
				results <- st.RemoveWorkspaceMember(ctx, testOrgID, ws.ID, actor, target)
			}

			// Queue both transactions at the workspace row before either can change a membership.
			err = db.WithTenant(ctx, pool, testOrgID, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, `SELECT id FROM workspaces WHERE org_id = $1 AND id = $2 FOR NO KEY UPDATE`, testOrgID, ws.ID); err != nil {
					return err
				}
				go change(testUserID, testViewerID, tc.demoteFirst)
				go change(testViewerID, testUserID, tc.demoteSecond)

				ticker := time.NewTicker(10 * time.Millisecond)
				defer ticker.Stop()
				for {
					select {
					case err := <-results:
						return fmt.Errorf("membership changed without waiting for the workspace row: %v", err)
					case <-ctx.Done():
						return ctx.Err()
					case <-ticker.C:
						var blocked int
						err := pool.QueryRow(ctx, `
							SELECT count(*) FROM pg_stat_activity
							WHERE datname = current_database() AND usename = current_user
							  AND wait_event_type = 'Lock' AND query LIKE '%FROM workspaces%'
						`).Scan(&blocked)
						if err != nil || blocked == 2 {
							return err
						}
					}
				}
			})
			if err != nil {
				t.Fatal(err)
			}
			var succeeded, forbidden int
			for range 2 {
				select {
				case err := <-results:
					switch {
					case err == nil:
						succeeded++
					case errors.Is(err, ErrForbidden):
						forbidden++
					default:
						t.Fatalf("unexpected concurrent membership change error: %v", err)
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}
			if succeeded != 1 || forbidden != 1 {
				t.Fatalf("succeeded = %d, forbidden = %d, want one of each", succeeded, forbidden)
			}
			members, err := st.ListWorkspaceMembers(ctx, testOrgID, ws.ID)
			if err != nil {
				t.Fatal(err)
			}
			var owners int
			for _, member := range members {
				if member.Role == domain.WorkspaceMemberRoleOwner {
					owners++
				}
			}
			if owners != 1 {
				t.Fatalf("members = %+v, want exactly one owner", members)
			}
		})
	}
}
