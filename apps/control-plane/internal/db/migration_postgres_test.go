package db

import (
	"context"
	"io/fs"
	"os"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/migrations"
)

const repairDialogMigration = "0047_repair_dialog_conversations.sql"

func TestMigrationReconcilesLegacyConversationRuns(t *testing.T) {
	pool := testdb.Owner(t)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()

	var initialized bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('schema_migrations') IS NOT NULL`).Scan(&initialized); err != nil {
		t.Fatal(err)
	}
	if initialized {
		if os.Getenv("DEOS_TEST_EXPECT_LEGACY_UPGRADE") == "1" {
			t.Fatal("the legacy migration upgrade requires an unused disposable database")
		}
		t.Skip("legacy migration upgrade requires a fresh fixture; run ./cmd/test-postgres ./internal/db")
	}
	if err := migrate(ctx, pool, legacyDialogMigrations(t)); err != nil {
		t.Fatalf("apply the legacy migrations: %v", err)
	}

	assertSchema := func(wantIndex, wantUpdate bool) {
		t.Helper()
		var index, read, insert, update bool
		err := pool.QueryRow(ctx, `
			SELECT EXISTS (
			    SELECT 1 FROM pg_catalog.pg_index
			    WHERE indexrelid = to_regclass('agent_conversation_runs_active_workspace_idx')
			      AND indrelid = 'agent_conversation_runs'::regclass
			      AND indisvalid AND indpred IS NOT NULL
			      AND pg_get_indexdef(indexrelid) LIKE '%(org_id, workspace_id, owner_user_id)%'
			),
			has_table_privilege('deos_app', 'agent_conversation_runs', 'SELECT'),
			has_table_privilege('deos_app', 'agent_conversation_runs', 'INSERT'),
			has_table_privilege('deos_app', 'agent_conversation_runs', 'UPDATE')
		`).Scan(&index, &read, &insert, &update)
		if err != nil {
			t.Fatal(err)
		}
		if index != wantIndex || !read || !insert || update != wantUpdate {
			t.Fatalf("dialog run schema: index=%t, SELECT=%t, INSERT=%t, UPDATE=%t; want index=%t, SELECT=true, INSERT=true, UPDATE=%t",
				index, read, insert, update, wantIndex, wantUpdate)
		}
	}
	assertSchema(false, true)

	const fixtureOrg = "00000000-0000-0000-0000-000000000001"
	const fixtureOwner = "00000000-0000-0000-0000-000000000002"
	var runID, workspaceID, conversationID string
	err := pool.QueryRow(ctx, `
		WITH workspace AS (
		    INSERT INTO workspaces (org_id, kind, owner_user_id, runtime_profile_id)
		    VALUES ($1, 'personal', $2, 'migration-fixture')
		    RETURNING id
		), conversation AS (
		    INSERT INTO agent_conversations (org_id, owner_user_id, workspace_id, title)
		    SELECT $1, $2, id, 'Legacy conversation' FROM workspace
		    RETURNING id, workspace_id
		)
		INSERT INTO agent_conversation_runs
		    (org_id, owner_user_id, workspace_id, conversation_id, idempotency_scope, client_key, request_hash)
		SELECT $1, $2, workspace_id, id, 'migration-fixture', 'legacy-run', repeat('a', 64) FROM conversation
		RETURNING id::text, workspace_id::text, conversation_id::text
	`, fixtureOrg, fixtureOwner).Scan(&runID, &workspaceID, &conversationID)
	if err != nil {
		t.Fatalf("create legacy dialog run: %v", err)
	}
	defer func() {
		if _, err := pool.Exec(ctx, `DELETE FROM workspaces WHERE id = $1`, workspaceID); err != nil {
			t.Errorf("remove the legacy workspace fixture: %v", err)
		}
	}()

	var firstApplied time.Time
	for attempt := 1; attempt <= 2; attempt++ {
		if err := Migrate(ctx, pool); err != nil {
			t.Fatalf("upgrade attempt %d: %v", attempt, err)
		}
		assertSchema(true, false)

		var found bool
		if err := pool.QueryRow(ctx, `
			SELECT EXISTS (
			    SELECT 1 FROM agent_conversation_runs
			    WHERE id = $1 AND workspace_id = $2 AND conversation_id = $3
			      AND org_id = $4 AND owner_user_id = $5 AND status = 'queued' AND client_key = 'legacy-run'
			)
		`, runID, workspaceID, conversationID, fixtureOrg, fixtureOwner).Scan(&found); err != nil || !found {
			t.Fatalf("upgrade attempt %d did not preserve the legacy dialog run: found=%t, err=%v", attempt, found, err)
		}
		var applied time.Time
		if err := pool.QueryRow(ctx, `SELECT applied_at FROM schema_migrations WHERE version = $1`, repairDialogMigration).Scan(&applied); err != nil {
			t.Fatalf("upgrade attempt %d did not record %s: %v", attempt, repairDialogMigration, err)
		}
		if attempt == 1 {
			firstApplied = applied
		} else if !firstApplied.Equal(applied) {
			t.Fatal("the migration ledger changed on retry")
		}
	}
}

func legacyDialogMigrations(t *testing.T) fs.FS {
	t.Helper()
	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		t.Fatal(err)
	}
	legacy := fstest.MapFS{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".sql") || name >= repairDialogMigration {
			continue
		}
		data, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if name == "0042_dialog_conversations.sql" {
			// Reconstruct the original SQL, reversing the two changes in fe4f16d.
			const index = "CREATE INDEX agent_conversation_runs_active_workspace_idx\n" +
				"    ON agent_conversation_runs(org_id, workspace_id, owner_user_id)\n" +
				"    WHERE status IN ('queued', 'running');\n"
			const grant = "GRANT SELECT, INSERT ON agent_conversation_runs TO deos_app;"
			text := strings.ReplaceAll(string(data), "\r\n", "\n")
			if !strings.Contains(text, index) || !strings.Contains(text, grant) {
				t.Fatal("0042 must retain the index and grant introduced by fe4f16d")
			}
			text = strings.Replace(text, index, "", 1)
			data = []byte(strings.Replace(text, grant, "GRANT SELECT, INSERT, UPDATE ON agent_conversation_runs TO deos_app;", 1))
		}
		legacy[name] = &fstest.MapFile{Data: data}
	}
	return legacy
}
