package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

// TestPostgresAgentDialogManagementAPI covers the archived list filter,
// directory binding at creation, archive/restore, rebind, and hard delete HTTP
// endpoints. Every mutation reuses the ordinary dialog ownership gate.
func TestPostgresAgentDialogManagementAPI(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(),
		WithCloudAgent(queue.NewStore(appPool)),
		WithCloudAgentDialog(dialogstore.New(appPool)))

	const testPassword = "fixture-agent-dialog-management-password"
	createLogin := func(role, slug, emailSuffix string, cleanup bool) loginResponse {
		t.Helper()
		email := role + "-" + emailSuffix + "@example.test"
		created, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Agent dialog management API", OrgSlug: slug,
			Email: email, Password: testPassword, Role: role, DisplayName: "Agent dialog management " + role,
		})
		if err != nil {
			t.Fatal(err)
		}
		if cleanup {
			t.Cleanup(func() {
				if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", created.OrgID); err != nil {
					t.Errorf("cleanup agent dialog management tenant: %v", err)
				}
			})
		}
		return login(t, router, email, testPassword)
	}

	suffix := uuid.NewString()
	owner := createLogin("owner", "agent-dialog-management-"+suffix, suffix, true)
	viewer := createLogin("viewer", "agent-dialog-management-"+suffix, "viewer-"+suffix, false)

	check := func(recv *httptest.ResponseRecorder, status int) {
		t.Helper()
		if recv.Code != status {
			t.Fatalf("expected HTTP %d, got %d: %s", status, recv.Code, recv.Body)
		}
	}
	orgBase := "/v1/orgs/" + owner.User.OrgID
	createdWorkspace := doJSON(t, router, http.MethodPost, orgBase+"/workspaces", owner.Token, "", nil)
	check(createdWorkspace, http.StatusCreated)
	var workspace domain.Workspace
	if err := json.Unmarshal(createdWorkspace.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}
	conversations := orgBase + "/workspaces/" + workspace.ID + "/agent/conversations"

	listItems := func(query string) []dialogstore.ConversationSummary {
		t.Helper()
		recv := doJSON(t, router, http.MethodGet, conversations+query, owner.Token, "", nil)
		check(recv, http.StatusOK)
		var body struct {
			Items []dialogstore.ConversationSummary `json:"items"`
		}
		if err := json.Unmarshal(recv.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode conversation list: %v", err)
		}
		return body.Items
	}

	// 1. Only archived conversations are listed under ?status=archived.
	if items := listItems("?status=archived"); len(items) != 0 {
		t.Fatalf("initial archived list = %+v", items)
	}

	// 2. Unknown status values are rejected before reaching the store.
	bogus := doJSON(t, router, http.MethodGet, conversations+"?status=bogus", owner.Token, "", nil)
	check(bogus, http.StatusBadRequest)
	var bogusBody errorBody
	if err := json.Unmarshal(bogus.Body.Bytes(), &bogusBody); err != nil || bogusBody.Code != "VALIDATION_ERROR" {
		t.Fatalf("bogus status body = %s, %v", bogus.Body, err)
	}

	// 3. A directory sent at creation is persisted and returned by the list.
	const directory = "projects/账本"
	created := doJSON(t, router, http.MethodPost, conversations, owner.Token, "management-key",
		map[string]string{"message": "整理账本", "directory": directory})
	check(created, http.StatusAccepted)
	var turn dialogstore.Turn
	if err := json.Unmarshal(created.Body.Bytes(), &turn); err != nil {
		t.Fatal(err)
	}
	active := listItems("?status=active")
	if len(active) != 1 || active[0].ID != turn.ConversationID ||
		active[0].Directory != directory || active[0].Kind != dialogstore.ConversationKindConversation {
		t.Fatalf("active list after create = %+v", active)
	}
	conversationPath := conversations + "/" + turn.ConversationID

	// 7. Another account cannot mutate the conversation, and the routes require
	// authentication. These run while the conversation still exists so the 404
	// comes from the ownership gate rather than from a missing row.
	check(doJSON(t, router, http.MethodPatch, conversationPath, viewer.Token, "",
		map[string]bool{"archived": true}), http.StatusNotFound)
	check(doJSON(t, router, http.MethodDelete, conversationPath, viewer.Token, "", nil), http.StatusNotFound)
	check(doJSON(t, router, http.MethodPatch, conversationPath, "", "",
		map[string]bool{"archived": true}), http.StatusUnauthorized)
	check(doJSON(t, router, http.MethodDelete, conversationPath, "", "", nil), http.StatusUnauthorized)

	// 8. A PATCH without archived or directory is a bad request, including an
	// empty body.
	check(doJSON(t, router, http.MethodPatch, conversationPath, owner.Token, "", nil), http.StatusBadRequest)
	check(doJSON(t, router, http.MethodPatch, conversationPath, owner.Token, "",
		map[string]string{}), http.StatusBadRequest)

	// 4. Archiving removes it from the active list and adds it to archived.
	check(doJSON(t, router, http.MethodPatch, conversationPath, owner.Token, "",
		map[string]bool{"archived": true}), http.StatusNoContent)
	if items := listItems("?status=active"); len(items) != 0 {
		t.Fatalf("active list after archive = %+v", items)
	}
	archived := listItems("?status=archived")
	if len(archived) != 1 || archived[0].ID != turn.ConversationID || archived[0].ArchivedAt == nil {
		t.Fatalf("archived list after archive = %+v", archived)
	}

	// 5. Rebinding the directory is rejected while a turn is queued.
	rebind := doJSON(t, router, http.MethodPatch, conversationPath, owner.Token, "",
		map[string]string{"directory": "projects/other"})
	check(rebind, http.StatusConflict)
	var rebindBody errorBody
	if err := json.Unmarshal(rebind.Body.Bytes(), &rebindBody); err != nil || rebindBody.Code != "AGENT_TURN_ACTIVE" {
		t.Fatalf("rebind conflict body = %s, %v", rebind.Body, err)
	}

	// 6. Deleting is blocked by the live turn, then succeeds once it finishes.
	check(doJSON(t, router, http.MethodDelete, conversationPath, owner.Token, "", nil), http.StatusConflict)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE agent_conversation_runs
		SET status='succeeded', finished_at=now(), lease_id=NULL, lease_until=NULL, updated_at=now()
		WHERE conversation_id=$1
	`, turn.ConversationID); err != nil {
		t.Fatal(err)
	}
	check(doJSON(t, router, http.MethodDelete, conversationPath, owner.Token, "", nil), http.StatusNoContent)
	check(doJSON(t, router, http.MethodGet, conversationPath, owner.Token, "", nil), http.StatusNotFound)
}
