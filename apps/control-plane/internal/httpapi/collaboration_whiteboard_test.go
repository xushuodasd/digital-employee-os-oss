package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestCollaborationWhiteboardAPI(t *testing.T) {
	runCollaborationWhiteboardAPI(t, store.NewMemory(), roomTestAccounts{
		org: demoOrgID, outsiderOrg: otherOrgID, owner: desktopUserID, member: viewerID,
		outsider: "00000000-0000-0000-0000-000000000011",
	}, nil)
}

func runCollaborationWhiteboardAPI(t *testing.T, st store.Store, accounts roomTestAccounts, ownerPool *pgxpool.Pool) string {
	t.Helper()
	ctx := t.Context()
	room, err := st.CreateCollaborationRoom(ctx, accounts.org, accounts.owner, "Board fixture")
	if err != nil {
		t.Fatal(err)
	}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), st, manager, internalToken, 12, testGatewayURL)
	owner := issueWorkspaceToken(t, manager, accounts.owner, accounts.org, "owner")
	member := issueWorkspaceToken(t, manager, accounts.member, accounts.org, "viewer")
	outsider := issueWorkspaceToken(t, manager, accounts.outsider, accounts.outsiderOrg, "owner")
	makeEndpoint := func(org, roomID string) string {
		return "/v1/orgs/" + org + "/collaboration-rooms/" + roomID + "/whiteboard"
	}
	endpoint := makeEndpoint(accounts.org, room.ID)
	request := func(method, target, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, strings.NewReader(body)).WithContext(ctx)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	check := func(res *httptest.ResponseRecorder, code int) {
		t.Helper()
		if res.Code != code || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("whiteboard response = %d, cache = %q, want %d no-store: %s", res.Code, res.Header().Get("Cache-Control"), code, res.Body.String())
		}
	}
	assertState := func(res *httptest.ResponseRecorder, revision int64, value string) {
		t.Helper()
		check(res, http.StatusOK)
		var state struct {
			Revision *int64                     `json:"revision"`
			Data     map[string]json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &state); err != nil || state.Revision == nil ||
			*state.Revision != revision || state.Data == nil || string(state.Data["shape"]) != value {
			t.Fatalf("unexpected whiteboard state: %s (%v)", res.Body.String(), err)
		}
	}
	const firstBody = `{"revision":0,"data":{"shape":"first"}}`
	const secondBody = `{"revision":0,"data":{"shape":"second"}}`
	const updateBody = `{"revision":1,"data":{"shape":"final"}}`

	check(request("GET", endpoint, "", ""), 401)
	assertState(request("GET", endpoint, owner, ""), 0, "")
	check(request("HEAD", endpoint, owner, ""), 200)
	if ownerPool != nil {
		var rowCount int
		if err := ownerPool.QueryRow(ctx, `SELECT count(*) FROM collaboration_room_whiteboards WHERE org_id=$1 AND room_id=$2`,
			accounts.org, room.ID).Scan(&rowCount); err != nil || rowCount != 0 {
			t.Fatalf("read created a persistence row: %d, %v", rowCount, err)
		}
	}
	for _, unauth := range []struct{ endpoint, token string }{
		{endpoint, member},
		{endpoint, outsider},
		{makeEndpoint(accounts.outsiderOrg, room.ID), outsider},
		{makeEndpoint(accounts.org, uuid.NewString()), owner},
		{makeEndpoint(accounts.org, "invalid"), owner},
	} {
		check(request("GET", unauth.endpoint, unauth.token, ""), 404)
		check(request("PUT", unauth.endpoint, unauth.token, firstBody), 404)
		check(request("PUT", unauth.endpoint, unauth.token, `not JSON`), 404)
	}
	for _, invalid := range []string{
		`{}`, `{"revision":0}`, `{"data":{}}`, `{"revision":-1,"data":{}}`, `{"revision":0,"data":null}`,
		`{"revision":0,"data":[]}`, `{"revision":0,"revision":0,"data":{}}`, `{"revision":0,"data":{},"orgId":"fake"}`,
		`{"revision":0,"data":{}} {}`, `{"revision":0,"data":{"bad":"` + string([]byte{0xff}) + `"}}`,
	} {
		check(request("PUT", endpoint, owner, invalid), 400)
	}
	check(request("PUT", endpoint, owner, firstBody+strings.Repeat(" ", (256<<10)-len(firstBody)+1)), 413)
	check(request("PUT", endpoint, owner, `{"revision":1,"data":{}}`), 409)
	ownerScope := store.CollaborationRoomScope{OrgID: accounts.org, RoomID: room.ID, UserID: accounts.owner}
	if err := st.SetCollaborationMember(ctx, ownerScope, accounts.member, true); err != nil {
		t.Fatal(err)
	}

	assertState(request("GET", endpoint, member, ""), 0, "")
	writers := make(chan *httptest.ResponseRecorder, 2)
	go func() { writers <- request("PUT", endpoint, owner, firstBody) }()
	go func() { writers <- request("PUT", endpoint, member, secondBody) }()
	first, second := <-writers, <-writers
	if first.Code != 200 {
		first, second = second, first
	}
	check(first, 200)
	check(second, 409)
	if saved := request("GET", endpoint, member, ""); saved.Body.String() != first.Body.String() {
		t.Fatalf("concurrent PUT winner = %s, persisted = %s", first.Body, saved.Body)
	}
	assertState(request("PUT", endpoint, member, updateBody), 2, `"final"`)
	if ownerPool == nil {
		if err := st.SetCollaborationMember(ctx, ownerScope, accounts.member, false); err != nil {
			t.Fatal(err)
		}
	} else {
		assertRacingWhiteboardRevocation(t, ownerPool, accounts, room.ID, func() *httptest.ResponseRecorder {
			return request("PUT", endpoint, member, `{"revision":2,"data":{"shape":"removed"}}`)
		})
	}
	check(request("GET", endpoint, member, ""), 404)
	check(request("PUT", endpoint, member, `{"revision":2,"data":{}}`), 404)
	assertState(request("GET", endpoint, owner, ""), 2, `"final"`)
	const clear = `{"revision":2,"data":{}}`
	assertState(request("PUT", endpoint, owner, clear+strings.Repeat(" ", (256<<10)-len(clear))), 3, "")

	otherRoom, err := st.CreateCollaborationRoom(ctx, accounts.org, accounts.owner, "Other room")
	if err != nil {
		t.Fatal(err)
	}
	assertState(request("GET", makeEndpoint(accounts.org, otherRoom.ID), owner, ""), 0, "")
	return room.ID
}

func assertRacingWhiteboardRevocation(t *testing.T, pool *pgxpool.Pool, accounts roomTestAccounts, roomID string, write func() *httptest.ResponseRecorder) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	revoke, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer revoke.Rollback(context.Background())
	if _, err := revoke.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('collaboration-room:' || $1::uuid::text, 0))`, roomID); err != nil {
		t.Fatal(err)
	}
	var pid int32
	if err := revoke.QueryRow(ctx, "SELECT pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	if _, err := revoke.Exec(ctx, `DELETE FROM collaboration_room_members WHERE org_id=$1 AND room_id=$2 AND user_id=$3`,
		accounts.org, roomID, accounts.member); err != nil {
		t.Fatal(err)
	}
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() { result <- write() }()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		var waiting bool
		err := pool.QueryRow(ctx, `SELECT EXISTS (
			SELECT FROM pg_locks waiter JOIN pg_locks holder
			USING (locktype, database, classid, objid, objsubid)
			WHERE holder.pid=$1 AND holder.granted AND NOT waiter.granted AND waiter.locktype='advisory'
		)`, pid).Scan(&waiting)
		if err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		select {
		case res := <-result:
			t.Fatalf("writer bypassed the room lock: %d %s", res.Code, res.Body.String())
		case <-ctx.Done():
			t.Fatal("writer did not wait for the room lock")
		case <-ticker.C:
		}
	}
	if err := revoke.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case response := <-result:
		if response.Code != 404 {
			t.Fatalf("racing revoked member = %d %s, want 404", response.Code, response.Body.String())
		}
	case <-ctx.Done():
		t.Fatal("writer did not return after revocation committed")
	}
}
