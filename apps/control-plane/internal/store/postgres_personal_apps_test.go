package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestPostgresPersonalAppRowPolicies(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)
	var role string
	if err := appPool.QueryRow(ctx, "SELECT current_user").Scan(&role); err != nil || role != "deos_app" {
		t.Fatalf("expected application role deos_app, got %q: %v", role, err)
	}

	var apps []domain.PersonalApp
	for _, owner := range []string{testUserID, testViewerID} {
		workspace, _, err := st.EnsurePersonalWorkspace(ctx, testOrgID, owner, domain.WorkspaceRuntimeInteractiveDefault)
		if err != nil {
			t.Fatal(err)
		}
		app, err := st.CreatePersonalApp(ctx, testOrgID, owner, "personal-row-policy",
			domain.PersonalAppInput{WorkspaceID: workspace.ID, Name: "个人应用"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.CreatePersonalAppRecord(ctx, testOrgID, owner, app.ID, "personal-row-policy", json.RawMessage(`{}`)); err != nil {
			t.Fatal(err)
		}
		apps = append(apps, app)
	}
	team, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	otherOrgWorkspace, _, err := st.EnsurePersonalWorkspace(ctx, testOtherOrg, "00000000-0000-0000-0000-000000000011", domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}

	for _, owner := range []string{"", apps[0].OwnerUserID, apps[1].OwnerUserID} {
		err := withPersonalAppTestOwner(ctx, appPool, testOrgID, owner, func(tx pgx.Tx) error {
			for _, table := range []string{"personal_apps", "personal_app_records"} {
				var owners []string
				if err := tx.QueryRow(ctx, "SELECT COALESCE(array_agg(owner_user_id::text), ARRAY[]::text[]) FROM "+table).Scan(&owners); err != nil {
					return err
				}
				if (owner == "" && len(owners) != 0) || (owner != "" && (len(owners) != 1 || owners[0] != owner)) {
					t.Errorf("bare %s query for owner %q returned %v", table, owner, owners)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatalf("bare reads: %v", err)
		}
	}

	expectState := func(err error, state string) {
		t.Helper()
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != state {
			t.Errorf("database error = %v, want SQLSTATE %s", err, state)
		}
	}
	insertApp := func(owner, workspaceID string) error {
		return withPersonalAppTestOwner(ctx, appPool, testOrgID, testUserID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `
				INSERT INTO personal_apps (org_id, owner_user_id, workspace_id, name)
				VALUES ($1, $2, $3, 'rejected')
			`, testOrgID, owner, workspaceID)
			return err
		})
	}
	expectState(insertApp(apps[1].OwnerUserID, apps[1].WorkspaceID), "42501")
	for _, wrong := range []string{apps[1].WorkspaceID, team.ID, otherOrgWorkspace.ID} {
		expectState(insertApp(testUserID, wrong), "23503")
	}
	insertRecord := func(owner string) error {
		return withPersonalAppTestOwner(ctx, appPool, testOrgID, testUserID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `
			INSERT INTO personal_app_records (org_id, owner_user_id, app_id, data, size_bytes)
			VALUES ($1, $2, $3, '{}'::jsonb, 2)
			`, testOrgID, owner, apps[1].ID)
			return err
		})
	}
	expectState(insertRecord(apps[1].OwnerUserID), "42501")
	expectState(insertRecord(testUserID), "23503")
}

func withPersonalAppTestOwner(
	ctx context.Context, pool *pgxpool.Pool, orgID, owner string, fn func(pgx.Tx) error,
) error {
	return db.WithTenant(ctx, pool, orgID, func(tx pgx.Tx) error {
		if owner != "" {
			if _, err := tx.Exec(ctx, "SELECT set_config('app.personal_app_owner_id', $1, true)", owner); err != nil {
				return err
			}
		}
		return fn(tx)
	})
}

func TestPostgresPersonalAppBoundaryAndVersion(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)

	ownerA := testUserID
	ownerB := testViewerID
	otherOrgID := testOtherOrg
	ownerOtherOrg := "00000000-0000-0000-0000-000000000011"

	workspaceA, _, err := st.EnsurePersonalWorkspace(
		ctx, testOrgID, ownerA, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure workspace A: %v", err)
	}
	workspaceB, _, err := st.EnsurePersonalWorkspace(
		ctx, testOrgID, ownerB, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure workspace B: %v", err)
	}
	workspaceOther, _, err := st.EnsurePersonalWorkspace(
		ctx, otherOrgID, ownerOtherOrg, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure other workspace: %v", err)
	}

	// 应用只能绑定调用者自己的个人工作区。
	if _, err := st.CreatePersonalApp(ctx, testOrgID, ownerA, "trace-pa-wrong-workspace",
		domain.PersonalAppInput{WorkspaceID: workspaceB.ID, Name: "wrong owner"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign workspace err = %v, want ErrNotFound", err)
	}
	teamWorkspace, _, err := st.EnsureTeamWorkspace(
		ctx, testOrgID, ownerA, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure team workspace: %v", err)
	}
	if _, err := st.CreatePersonalApp(ctx, testOrgID, ownerA, "trace-pa-team",
		domain.PersonalAppInput{WorkspaceID: teamWorkspace.ID, Name: "team"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("team workspace err = %v, want ErrNotFound", err)
	}
	if _, err := st.CreatePersonalApp(ctx, testOrgID, ownerA, "trace-pa-empty",
		domain.PersonalAppInput{WorkspaceID: workspaceA.ID}); !errors.Is(err, ErrValidation) {
		t.Fatalf("empty name err = %v, want ErrValidation", err)
	}

	appA, err := st.CreatePersonalApp(ctx, testOrgID, ownerA, "trace-pa-create-a",
		domain.PersonalAppInput{WorkspaceID: workspaceA.ID, Name: "清单", Description: "个人清单"})
	if err != nil {
		t.Fatalf("create app A: %v", err)
	}
	appA2, err := st.CreatePersonalApp(ctx, testOrgID, ownerA, "trace-pa-create-a2",
		domain.PersonalAppInput{WorkspaceID: workspaceA.ID, Name: "看板"})
	if err != nil {
		t.Fatalf("create app A2: %v", err)
	}
	appB, err := st.CreatePersonalApp(ctx, testOrgID, ownerB, "trace-pa-create-b",
		domain.PersonalAppInput{WorkspaceID: workspaceB.ID, Name: "B 的应用"})
	if err != nil {
		t.Fatalf("create app B: %v", err)
	}
	appOther, err := st.CreatePersonalApp(ctx, otherOrgID, ownerOtherOrg, "trace-pa-create-other",
		domain.PersonalAppInput{WorkspaceID: workspaceOther.ID, Name: "其他组织应用"})
	if err != nil {
		t.Fatalf("create other app: %v", err)
	}

	listA, err := st.ListPersonalApps(ctx, testOrgID, ownerA)
	if err != nil {
		t.Fatalf("list apps A: %v", err)
	}
	if len(listA) != 2 || !containsPersonalApp(listA, appA.ID) || !containsPersonalApp(listA, appA2.ID) {
		t.Fatalf("list A = %+v, want two own apps", listA)
	}
	listB, err := st.ListPersonalApps(ctx, testOrgID, ownerB)
	if err != nil {
		t.Fatalf("list apps B: %v", err)
	}
	if len(listB) != 1 || listB[0].ID != appB.ID {
		t.Fatalf("list B = %+v, want only app B", listB)
	}

	if _, err := st.GetPersonalApp(ctx, testOrgID, ownerB, appA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("same-org other owner get err = %v, want ErrNotFound", err)
	}
	if _, err := st.GetPersonalApp(ctx, otherOrgID, ownerOtherOrg, appA.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org get err = %v, want ErrNotFound", err)
	}
	if _, err := st.GetPersonalApp(ctx, testOrgID, ownerA, appOther.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org app from origin err = %v, want ErrNotFound", err)
	}
	if _, err := st.CreatePersonalAppRecord(ctx, testOrgID, ownerA, appA.ID,
		"trace-pa-invalid-json", json.RawMessage(`{"name":"\u0000"}`)); !errors.Is(err, ErrValidation) {
		t.Fatalf("unsupported JSON string err=%v, want ErrValidation", err)
	}

	record1, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, ownerA, appA.ID, "trace-pa-rec-1", json.RawMessage(`{"title":"第一版","done":false}`),
	)
	if err != nil {
		t.Fatalf("create record 1: %v", err)
	}
	if record1.Version != 1 || record1.AppID != appA.ID || record1.SizeBytes == 0 {
		t.Fatalf("unexpected record 1: %+v", record1)
	}
	record2, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, ownerA, appA.ID, "trace-pa-rec-2", json.RawMessage(`{"title":"另一条"}`),
	)
	if err != nil {
		t.Fatalf("create record 2: %v", err)
	}

	listRecords, err := st.ListPersonalAppRecords(ctx, testOrgID, ownerA, appA.ID, 100, 0)
	if err != nil {
		t.Fatalf("list records: %v", err)
	}
	if len(listRecords) != 2 {
		t.Fatalf("records = %d, want 2", len(listRecords))
	}
	emptyRecords, err := st.ListPersonalAppRecords(ctx, testOrgID, ownerA, appA2.ID, 100, 0)
	if err != nil {
		t.Fatalf("list empty app records: %v", err)
	}
	if len(emptyRecords) != 0 {
		t.Fatalf("app A2 records = %d, want 0", len(emptyRecords))
	}

	// 跨应用：同一账号的另一应用不能读、改、删本条记录。
	if _, err := st.GetPersonalAppRecord(ctx, testOrgID, ownerA, appA2.ID, record1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-app get err = %v, want ErrNotFound", err)
	}
	if _, err := st.UpdatePersonalAppRecord(
		ctx, testOrgID, ownerA, appA2.ID, record1.ID, "trace-pa-cross-update",
		json.RawMessage(`{"title":"hijack"}`), 1,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-app update err = %v, want ErrNotFound", err)
	}
	if err := st.DeletePersonalAppRecord(
		ctx, testOrgID, ownerA, appA2.ID, record1.ID, "trace-pa-cross-delete", record1.Version,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-app delete err = %v, want ErrNotFound", err)
	}

	if found, err := st.HasPersonalAppRecords(ctx, testOrgID, ownerA, appA.ID); err != nil || !found {
		t.Fatalf("record presence = %v, %v", found, err)
	}
	if found, err := st.HasPersonalAppRecords(ctx, testOrgID, ownerA, appA2.ID); err != nil || found {
		t.Fatalf("empty app record presence = %v, %v", found, err)
	}
	if found, err := st.HasPersonalAppRecords(ctx, testOrgID, ownerB, appA.ID); !errors.Is(err, ErrNotFound) || found {
		t.Fatalf("other account discovered record presence = %v, %v", found, err)
	}

	// 同组织不同账号与跨组织：都不能列记录或写入。
	if _, err := st.ListPersonalAppRecords(ctx, testOrgID, ownerB, appA.ID, 100, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("same-org other owner list err = %v, want ErrNotFound", err)
	}
	if _, err := st.ListPersonalAppRecords(ctx, otherOrgID, ownerOtherOrg, appA.ID, 100, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org list err = %v, want ErrNotFound", err)
	}
	if _, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, ownerB, appA.ID, "trace-pa-foreign-create", json.RawMessage(`{}`),
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("same-org other owner create err = %v, want ErrNotFound", err)
	}

	updated, err := st.UpdatePersonalAppRecord(
		ctx, testOrgID, ownerA, appA.ID, record1.ID, "trace-pa-update-1",
		json.RawMessage(`{"title":"第二版","done":true}`), 1,
	)
	if err != nil {
		t.Fatalf("update record: %v", err)
	}
	if updated.Version != 2 || decodeTitle(t, updated.Data) != "第二版" {
		t.Fatalf("updated record = %+v", updated)
	}

	// 过期版本必须冲突，且不能覆盖已提交内容。
	if _, err := st.UpdatePersonalAppRecord(
		ctx, testOrgID, ownerA, appA.ID, record1.ID, "trace-pa-update-stale",
		json.RawMessage(`{"title":"过期覆盖"}`), 1,
	); !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("stale update err = %v, want ErrVersionConflict", err)
	}
	current, err := st.GetPersonalAppRecord(ctx, testOrgID, ownerA, appA.ID, record1.ID)
	if err != nil {
		t.Fatalf("get updated record: %v", err)
	}
	if current.Version != 2 || decodeTitle(t, current.Data) != "第二版" {
		t.Fatalf("stale update changed record: %+v", current)
	}
	if err := st.DeletePersonalAppRecord(ctx, testOrgID, ownerA, appA.ID, record1.ID,
		"trace-pa-stale-delete", record1.Version); !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("stale delete error=%v, want ErrVersionConflict", err)
	}
	if current, err := st.GetPersonalAppRecord(ctx, testOrgID, ownerA, appA.ID, record1.ID); err != nil || current.Version != 2 {
		t.Fatalf("record after stale delete version=%d error=%v", current.Version, err)
	}

	if err := st.DeletePersonalAppRecord(
		ctx, testOrgID, ownerA, appA.ID, record2.ID, "trace-pa-delete-2", record2.Version,
	); err != nil {
		t.Fatalf("delete record: %v", err)
	}
	if err := st.DeletePersonalAppRecord(
		ctx, testOrgID, ownerA, appA.ID, record2.ID, "trace-pa-delete-2-again", record2.Version,
	); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete err = %v, want ErrNotFound", err)
	}

	if err := st.DeletePersonalApp(ctx, testOrgID, ownerB, appA.ID, "trace-pa-delete-foreign", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("same-org other owner delete err = %v, want ErrNotFound", err)
	}
	if err := st.DeletePersonalApp(ctx, otherOrgID, ownerOtherOrg, appA.ID, "trace-pa-delete-cross-org", nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-org delete err = %v, want ErrNotFound", err)
	}
	if err := st.DeletePersonalApp(ctx, testOrgID, ownerA, appA.ID, "trace-pa-delete-app", nil); err != nil {
		t.Fatalf("delete app: %v", err)
	}
	if _, err := st.ListPersonalAppRecords(ctx, testOrgID, ownerA, appA.ID, 100, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("list deleted app records err = %v, want ErrNotFound", err)
	}

	// RLS：没有租户上下文时，应用表对 deos_app 不可见。
	var visible int
	if err := appPool.QueryRow(ctx, `SELECT count(*) FROM personal_apps`).Scan(&visible); err != nil {
		t.Fatalf("query without tenant context: %v", err)
	}
	if visible != 0 {
		t.Fatalf("personal_apps without tenant context = %d, want 0", visible)
	}

	audits, err := st.ListAudit(ctx, testOrgID, domain.AuditFilter{Limit: 100, Offset: 0})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	for _, action := range []string{
		"personal_app.create",
		"personal_app.record.create",
		"personal_app.record.update",
		"personal_app.record.delete",
		"personal_app.delete",
	} {
		if !containsAuditAction(audits, action) {
			t.Fatalf("audit action %s missing: %+v", action, audits)
		}
	}
}

func TestPostgresPersonalAppCapacity(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)
	owner := testUserID

	workspace, _, err := st.EnsurePersonalWorkspace(
		ctx, testOrgID, owner, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure workspace: %v", err)
	}
	app, err := st.CreatePersonalApp(ctx, testOrgID, owner, "trace-pa-capacity-app",
		domain.PersonalAppInput{WorkspaceID: workspace.ID, Name: "容量测试"})
	if err != nil {
		t.Fatalf("create app: %v", err)
	}

	// 单条边界：64 KiB 合法，超出必须拒绝。
	atLimit := json.RawMessage(`"` + strings.Repeat("x", domain.PersonalAppRecordMaxBytes-2) + `"`)
	if len(atLimit) != domain.PersonalAppRecordMaxBytes {
		t.Fatalf("fixture size = %d", len(atLimit))
	}
	if _, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, owner, app.ID, "trace-pa-capacity-max", atLimit,
	); err != nil {
		t.Fatalf("record at size limit: %v", err)
	}
	overLimit := json.RawMessage(`"` + strings.Repeat("x", domain.PersonalAppRecordMaxBytes-1) + `"`)
	if _, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, owner, app.ID, "trace-pa-capacity-over", overLimit,
	); !errors.Is(err, ErrPayloadTooLarge) {
		t.Fatalf("oversized record err = %v, want ErrPayloadTooLarge", err)
	}

	// 条数边界：直接用租户连接铺满记录，再验证 store 拒绝新写入。
	if err := withPersonalAppTestOwner(ctx, appPool, testOrgID, owner, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO personal_app_records (org_id, owner_user_id, app_id, data, size_bytes)
			SELECT $1::uuid, $2::uuid, $3::uuid, '{}'::jsonb, 2
			FROM generate_series(1, $4::integer)
		`, testOrgID, owner, app.ID, domain.PersonalAppMaxRecords-1)
		return err
	}); err != nil {
		t.Fatalf("seed records to count limit: %v", err)
	}
	if _, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, owner, app.ID, "trace-pa-capacity-count", json.RawMessage(`{}`),
	); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("record count err = %v, want ErrQuotaExceeded", err)
	}

	byteApp, err := st.CreatePersonalApp(ctx, testOrgID, owner, "trace-pa-byte-capacity-app",
		domain.PersonalAppInput{WorkspaceID: workspace.ID, Name: "字节容量测试"})
	if err != nil {
		t.Fatal(err)
	}
	const batches = domain.PersonalAppMaxTotalBytes/domain.PersonalAppRecordMaxBytes - 1
	if err := withPersonalAppTestOwner(ctx, appPool, testOrgID, owner, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO personal_app_records (org_id, owner_user_id, app_id, data, size_bytes)
			SELECT $1::uuid, $2::uuid, $3::uuid, to_jsonb(repeat('x', $4::int - 2)), $4::int
			FROM generate_series(1, $5::int)
		`, testOrgID, owner, byteApp.ID, domain.PersonalAppRecordMaxBytes, batches)
		return err
	}); err != nil {
		t.Fatalf("seed records near byte limit: %v", err)
	}
	data4KiB := json.RawMessage(`"` + strings.Repeat("x", 4096-2) + `"`)
	record, err := st.CreatePersonalAppRecord(ctx, testOrgID, owner, byteApp.ID, "trace-pa-4k", data4KiB)
	if err != nil || record.SizeBytes != 4096 {
		t.Fatalf("4 KiB record size=%d error=%v", record.SizeBytes, err)
	}
	filler, err := st.CreatePersonalAppRecord(ctx, testOrgID, owner, byteApp.ID, "trace-pa-byte-filler", json.RawMessage(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdatePersonalAppRecord(ctx, testOrgID, owner, byteApp.ID, record.ID,
		"trace-pa-exceeds-total", atLimit, record.Version); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("update past byte limit error=%v, want ErrQuotaExceeded", err)
	}
	if err := st.DeletePersonalAppRecord(ctx, testOrgID, owner, byteApp.ID, filler.ID,
		"trace-pa-byte-remove-filler", filler.Version); err != nil {
		t.Fatal(err)
	}
	updated, err := st.UpdatePersonalAppRecord(ctx, testOrgID, owner, byteApp.ID, record.ID,
		"trace-pa-sets-total", atLimit, record.Version)
	if err != nil || updated.SizeBytes != domain.PersonalAppRecordMaxBytes || updated.Version != record.Version+1 {
		t.Fatalf("update to exact byte limit size=%d version=%d error=%v", updated.SizeBytes, updated.Version, err)
	}
	if _, err := st.CreatePersonalAppRecord(ctx, testOrgID, owner, byteApp.ID, "trace-pa-exceeds-total-create",
		json.RawMessage(`{}`)); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("create past byte limit error=%v, want ErrQuotaExceeded", err)
	}
}

func TestPostgresPersonalAppConcurrentCAS(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	owner := testUserID

	workspace, _, err := st.EnsurePersonalWorkspace(
		ctx, testOrgID, owner, domain.WorkspaceRuntimeInteractiveDefault,
	)
	if err != nil {
		t.Fatalf("ensure workspace: %v", err)
	}
	app, err := st.CreatePersonalApp(ctx, testOrgID, owner, "trace-pa-cas-app",
		domain.PersonalAppInput{WorkspaceID: workspace.ID, Name: "并发测试"})
	if err != nil {
		t.Fatalf("create app: %v", err)
	}
	record, err := st.CreatePersonalAppRecord(
		ctx, testOrgID, owner, app.ID, "trace-pa-cas-create", json.RawMessage(`{"writer":-1}`),
	)
	if err != nil {
		t.Fatalf("create record: %v", err)
	}

	const workers = 8
	errs := make([]error, workers)
	var wg sync.WaitGroup
	for index := 0; index < workers; index++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			_, updateErr := st.UpdatePersonalAppRecord(
				ctx, testOrgID, owner, app.ID, record.ID,
				fmt.Sprintf("trace-pa-cas-%d", index),
				json.RawMessage(fmt.Sprintf(`{"writer":%d}`, index)),
				1,
			)
			errs[index] = updateErr
		}(index)
	}
	wg.Wait()

	successes := 0
	conflicts := 0
	for _, updateErr := range errs {
		switch {
		case updateErr == nil:
			successes++
		case errors.Is(updateErr, ErrVersionConflict):
			conflicts++
		default:
			t.Fatalf("unexpected update error: %v", updateErr)
		}
	}
	if successes != 1 || conflicts != workers-1 {
		t.Fatalf("successes = %d, conflicts = %d, want 1 and %d", successes, conflicts, workers-1)
	}

	current, err := st.GetPersonalAppRecord(ctx, testOrgID, owner, app.ID, record.ID)
	if err != nil {
		t.Fatalf("get record: %v", err)
	}
	if current.Version != 2 {
		t.Fatalf("version = %d, want 2", current.Version)
	}
}

func TestPostgresPersonalAppLaunchHoldsPublicationLock(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	workspace, _, err := st.EnsurePersonalWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	app, err := st.CreatePersonalApp(ctx, testOrgID, testUserID, "launch-lock", domain.PersonalAppInput{
		WorkspaceID: workspace.ID, Name: "Published program launch",
	})
	if err != nil {
		t.Fatal(err)
	}
	var first, second string
	if err := db.WithPersonalAppOwner(ctx, pool, testOrgID, testUserID, func(tx pgx.Tx) error {
		for index, target := range []*string{&first, &second} {
			if err := tx.QueryRow(ctx, `
				INSERT INTO personal_app_versions (app_id, org_id, owner_user_id, version_number, definition)
				VALUES ($1, $2, $3, $4, jsonb_build_object('kind','linux-web-program','digest',repeat('a',64)))
				RETURNING id
			`, app.ID, testOrgID, testUserID, index+1).Scan(target); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.PublishPersonalAppVersion(ctx, testOrgID, testUserID, app.ID, first, "", "publish-first"); err != nil {
		t.Fatal(err)
	}

	assertLocked := func(ctx context.Context) error {
		// A second connection contends for the exact row used by publication.
		lockErr := db.WithPersonalAppOwner(ctx, pool, testOrgID, testUserID, func(tx pgx.Tx) error {
			var id string
			return tx.QueryRow(ctx, "SELECT id FROM personal_apps WHERE id=$1 FOR UPDATE NOWAIT", app.ID).Scan(&id)
		})
		var pgErr *pgconn.PgError
		if !errors.As(lockErr, &pgErr) || pgErr.Code != "55P03" {
			return fmt.Errorf("concurrent publication row must be locked during launch: %v", lockErr)
		}
		return nil
	}
	for _, preview := range []bool{true, false} {
		if err := st.WithPersonalAppLaunch(ctx, testOrgID, testUserID, app.ID, first, preview, assertLocked); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.PublishPersonalAppVersion(ctx, testOrgID, testUserID, app.ID, second, first, "publish-second"); err != nil {
		t.Fatalf("the publication lock must be released after launch: %v", err)
	}
	wrongLaunch := func(context.Context) error { return errors.New("unexpected launch") }
	if err := st.WithPersonalAppLaunch(ctx, testOrgID, testUserID, app.ID, first, false, wrongLaunch); !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("stale release launch: %v", err)
	}
	if err := st.WithPersonalAppLaunch(ctx, testOrgID, testViewerID, app.ID, second, false, wrongLaunch); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another account's release launch: %v", err)
	}

	failStop := func(context.Context, domain.PersonalApp, string, string) error { return errors.New("node unavailable") }
	if err := st.DeletePersonalApp(ctx, testOrgID, testUserID, app.ID, "delete-unavailable", failStop); !errors.Is(err, ErrPersonalProgramCleanup) {
		t.Fatalf("cleanup failure = %v", err)
	}
	if release, err := st.GetPersonalAppRelease(ctx, testOrgID, testUserID, app.ID); err != nil || release.VersionID != second {
		t.Fatalf("cleanup failure changed release: %+v, %v", release, err)
	}
	stopped := map[string]bool{}
	stop := func(ctx context.Context, target domain.PersonalApp, version, digest string) error {
		if target.ID != app.ID || target.WorkspaceID != workspace.ID || target.OwnerUserID != testUserID ||
			target.OrgID != testOrgID || digest != strings.Repeat("a", 64) || stopped[version] {
			return errors.New("unexpected cleanup target")
		}
		stopped[version] = true
		return assertLocked(ctx)
	}
	if err := st.DeletePersonalApp(ctx, testOrgID, testUserID, app.ID, "delete-retry", stop); err != nil {
		t.Fatal(err)
	}
	if len(stopped) != 2 || !stopped[first] || !stopped[second] {
		t.Fatalf("cleaned versions = %v", stopped)
	}
	if err := st.WithPersonalAppLaunch(ctx, testOrgID, testUserID, app.ID, first, true, wrongLaunch); !errors.Is(err, ErrNotFound) {
		t.Fatalf("preview after deletion = %v", err)
	}
}

func containsPersonalApp(items []domain.PersonalApp, appID string) bool {
	for _, item := range items {
		if item.ID == appID {
			return true
		}
	}
	return false
}

func containsAuditAction(entries []domain.AuditEntry, action string) bool {
	for _, entry := range entries {
		if entry.Action == action {
			return true
		}
	}
	return false
}

func decodeTitle(t *testing.T, data json.RawMessage) string {
	t.Helper()
	var value struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatalf("decode record data: %v", err)
	}
	return value.Title
}
