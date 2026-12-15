package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type roomTestAccounts struct {
	org, outsiderOrg, owner, member, outsider string
}

func TestCollaborationRoomAPI(t *testing.T) {
	runCollaborationRoomAPI(t, store.NewMemory(), roomTestAccounts{
		org: demoOrgID, outsiderOrg: otherOrgID, owner: desktopUserID, member: viewerID,
		outsider: "00000000-0000-0000-0000-000000000011",
	}, nil)
}

func TestPostgresCollaborationRoomAPI(t *testing.T) {
	ownerPool, appPool := testdb.Open(t)
	ctx := t.Context()
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	a := roomTestAccounts{
		org: uuid.NewString(), outsiderOrg: uuid.NewString(), owner: uuid.NewString(),
		member: uuid.NewString(), outsider: uuid.NewString(),
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id IN ($1,$2)", a.org, a.outsiderOrg); err != nil {
			t.Error(err)
		}
	})
	if _, err := ownerPool.Exec(ctx, "INSERT INTO orgs (id,name,slug) VALUES ($1,'Room',$3),($2,'External',$4)",
		a.org, a.outsiderOrg, "room-"+a.org, "room-"+a.outsiderOrg); err != nil {
		t.Fatal(err)
	}
	for _, user := range []struct{ org, id, name string }{
		{a.org, a.owner, "Owner"}, {a.org, a.member, "Member"}, {a.outsiderOrg, a.outsider, "Outsider"},
	} {
		if _, err := ownerPool.Exec(ctx,
			"INSERT INTO users (id,org_id,email,password_hash,display_name) VALUES ($1,$2,$3,'unused',$4)",
			user.id, user.org, user.id+"@room.test", user.name); err != nil {
			t.Fatal(err)
		}
	}
	postgres := store.NewPostgres(appPool)
	var whiteboardRoom string
	if !t.Run("whiteboard", func(t *testing.T) { whiteboardRoom = runCollaborationWhiteboardAPI(t, postgres, a, ownerPool) }) {
		return
	}
	room := runCollaborationRoomAPI(t, postgres, a, &collaborationRunFixture{
		store: queue.NewStore(appPool),
		seed: func(workspaceID, filePath, skill string) string {
			id := uuid.NewString()
			if _, err := ownerPool.Exec(ctx, `INSERT INTO cloud_agent_runs
			    (id,org_id,owner_user_id,workspace_id,skill,trigger,status,spec,result)
			    VALUES ($1,$2,$3,$4,$5,'manual','succeeded','{}',jsonb_build_object('path',$6::text))`,
				id, a.org, a.owner, workspaceID, skill, filePath); err != nil {
				t.Fatal(err)
			}
			return id
		},
	})
	for _, check := range []struct {
		name, org, subject string
		visible            int
	}{
		{"owner", a.org, a.owner, 1}, {"revoked member", a.org, a.member, 0},
		{"other tenant", a.outsiderOrg, a.outsider, 0}, {"missing subject", a.org, "", 0},
	} {
		t.Run("database visibility for "+check.name, func(t *testing.T) {
			err := db.WithCollaborationUser(t.Context(), appPool, check.org, check.subject, func(tx pgx.Tx) error {
				for _, query := range []string{
					"SELECT count(*) FROM collaboration_rooms WHERE id=$1",
					"SELECT count(*) FROM collaboration_room_members WHERE room_id=$1",
					"SELECT count(*) FROM collaboration_room_messages WHERE room_id=$1 AND body='plain <text>'",
					"SELECT count(*) FROM collaboration_room_artifacts WHERE room_id=$1 AND name='brief.md'",
				} {
					var count int
					if err := tx.QueryRow(t.Context(), query, room).Scan(&count); err != nil {
						return err
					}
					if count != check.visible {
						t.Errorf("visible=%d want %d for %q", count, check.visible, query)
					}
				}
				var visibleBoards int
				if err := tx.QueryRow(t.Context(), `SELECT count(*) FROM collaboration_room_whiteboards WHERE room_id=$1`,
					whiteboardRoom).Scan(&visibleBoards); err != nil {
					return err
				}
				if visibleBoards != check.visible {
					t.Errorf("RLS visible whiteboards = %d, want %d", visibleBoards, check.visible)
				}
				if check.visible == 0 {
					result, err := tx.Exec(t.Context(), `UPDATE collaboration_room_whiteboards SET revision=revision+1 WHERE room_id=$1`, whiteboardRoom)
					if err != nil {
						return err
					}
					if result.RowsAffected() != 0 {
						t.Error("the app role updated a whiteboard outside the member scope")
					}
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCollaborationRoomHeadIsReadOnly(t *testing.T) {
	memory := store.NewMemory()
	volumes := nodeagent.NewFakeVolumes()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	opts := WithWorkspaceRuntime(nil, volumes, workspace.DefaultInteractiveProfile("img"), "node-a", "")
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), memory, manager, internalToken, 12, testGatewayURL, opts)
	token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/collaboration-rooms"
	created := doJSON(t, router, "POST", base, token, "", map[string]string{"name": "Read-only check"})
	var room struct {
		Room struct{ ID string }
	}
	if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &room) != nil {
		t.Fatalf("seed room: %d %s", created.Code, created.Body)
	}
	roomPath := base + "/" + room.Room.ID
	memberPath := roomPath + "/members/" + viewerID
	add := doJSON(t, router, "PUT", memberPath, token, "", nil)
	if add.Code != 204 {
		t.Fatalf("seed room member: %d %s", add.Code, add.Body)
	}
	workspaces := "/v1/orgs/" + demoOrgID + "/workspaces"
	createdWorkspace := doJSON(t, router, "POST", workspaces, token, "", nil)
	var ws domain.Workspace
	if createdWorkspace.Code != 201 || json.Unmarshal(createdWorkspace.Body.Bytes(), &ws) != nil {
		t.Fatalf("seed workspace: %d %s", createdWorkspace.Code, createdWorkspace.Body)
	}
	if write := putContent(t, router, workspaces+"/"+ws.ID+"/content?path=head.md", token, []byte("private")); write.Code != 204 {
		t.Fatalf("seed workspace file: %d %s", write.Code, write.Body)
	}

	for _, check := range []struct {
		name, path string
		body       any
		status     int
		protected  string
	}{
		{"rooms", base, map[string]string{"name": "unexpected room"}, 200, "unexpected room"},
		{"messages", roomPath + "/messages", map[string]string{"body": "unexpected message", "clientId": "head"}, 200, "unexpected message"},
		{"artifacts", roomPath + "/artifacts", map[string]string{"workspaceId": ws.ID, "path": "head.md", "clientId": "head"}, 200, "head.md"},
		{"members", roomPath + "/members", nil, 200, ""},
		{"member target", memberPath, nil, 405, ""},
	} {
		t.Run(check.name, func(t *testing.T) {
			response := doJSON(t, router, http.MethodHead, check.path, token, "", check.body)
			if response.Code != check.status {
				t.Errorf("HEAD status = %d, want %d", response.Code, check.status)
			}
			if check.protected != "" {
				list := doJSON(t, router, http.MethodGet, check.path, token, "", nil)
				if strings.Contains(list.Body.String(), check.protected) {
					t.Errorf("HEAD mutated %s: %s", check.path, list.Body)
				}
			}
		})
	}
	roster := doJSON(t, router, http.MethodGet, roomPath+"/members", token, "", nil)
	if !strings.Contains(roster.Body.String(), viewerID) {
		t.Errorf("HEAD removed previously authorized member: %s", roster.Body)
	}
}

type collaborationRetryVolumes struct {
	*nodeagent.FakeVolumes
	interrupt       bool
	competingUpload bool
}

func (v *collaborationRetryVolumes) UploadIfAbsent(
	ctx context.Context, volumeID, orgID, path string, body io.Reader, size int64,
) error {
	if v.competingUpload {
		v.competingUpload = false
		// A previous attempt finishes between the destination probe and this upload.
		content := strings.NewReader("first writer")
		if err := v.FakeVolumes.UploadIfAbsent(ctx, volumeID, orgID, path, content, int64(content.Len())); err != nil {
			return err
		}
		return nodeagent.ErrFileExists
	}
	err := v.FakeVolumes.UploadIfAbsent(ctx, volumeID, orgID, path, body, size)
	if err == nil && v.interrupt {
		v.interrupt = false
		return io.ErrUnexpectedEOF
	}
	return err
}

type collaborationRunFixture struct {
	store *queue.Store
	seed  func(workspaceID, filePath, skill string) string
}

func runCollaborationRoomAPI(t *testing.T, st store.Store, a roomTestAccounts, runs *collaborationRunFixture) string {
	t.Helper()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	volumes := &collaborationRetryVolumes{FakeVolumes: nodeagent.NewFakeVolumes()}
	opts := []Option{WithWorkspaceRuntime(nil, volumes, workspace.DefaultInteractiveProfile("img"), "node-a", "")}
	if runs != nil {
		opts = append(opts, WithCloudAgent(runs.store))
	}
	newRouter := func() http.Handler {
		return NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), st, manager, internalToken, 12,
			testGatewayURL, opts...)
	}
	router := newRouter()
	owner := issueWorkspaceToken(t, manager, a.owner, a.org, "owner")
	member := issueWorkspaceToken(t, manager, a.member, a.org, "viewer")
	outsider := issueWorkspaceToken(t, manager, a.outsider, a.outsiderOrg, "owner")
	base := "/v1/orgs/" + a.org + "/collaboration-rooms"
	foreign := "/v1/orgs/" + a.outsiderOrg + "/collaboration-rooms"

	request := func(method, endpoint, token string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		res := doJSON(t, router, method, endpoint, token, "", body)
		if res.Code != status {
			t.Fatalf("%s %s = %d want %d, %s", method, endpoint, res.Code, status, res.Body.String())
		}
		return res
	}
	request("GET", base, "", nil, 401)
	request("POST", base, owner, map[string]any{"name": " "}, 400)
	created := request("POST", base, owner, map[string]any{"name": "政策资料"}, 201)
	var room struct {
		Room struct {
			ID, Name, OwnerId string
		}
	}
	if err := json.Unmarshal(created.Body.Bytes(), &room); err != nil {
		t.Fatal(err)
	}
	id := room.Room.ID
	if _, err := uuid.Parse(id); err != nil || room.Room.Name != "政策资料" || room.Room.OwnerId != a.owner {
		t.Fatalf("invalid room: %s", created.Body.String())
	}
	thread := base + "/" + id
	request("GET", thread+"/messages", member, nil, 404)
	request("GET", thread+"/messages", outsider, nil, 403)
	request("GET", foreign+"/"+id+"/messages", outsider, nil, 404)
	request("PUT", thread+"/members/"+a.outsider, owner, nil, 404)
	request("PUT", thread+"/members/"+a.member, owner, nil, 204)
	request("PUT", thread+"/members/"+a.member, owner, nil, 204)
	request("PUT", thread+"/members/"+a.outsider, member, nil, 403)
	if res := request("GET", thread+"/members", member, nil, 200); !strings.Contains(res.Body.String(), a.member) {
		t.Fatal(res.Body.String())
	}
	if res := request("GET", base, member, nil, 200); !strings.Contains(res.Body.String(), id) {
		t.Fatal(res.Body.String())
	}
	messages := thread + "/messages"
	request("POST", messages, member, map[string]any{"body": "hi", "clientId": "fake", "authorId": a.owner}, 400)
	submissions := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			submissions <- doJSON(t, router, "POST", messages, member, "", map[string]string{"body": "plain <text>", "clientId": "member-retry"})
		}()
	}
	first, second := <-submissions, <-submissions
	if first.Code != 201 || second.Code != 201 || first.Body.String() != second.Body.String() ||
		!strings.Contains(first.Body.String(), a.member) {
		t.Fatalf("concurrent retry: %d %s / %d %s", first.Code, first.Body, second.Code, second.Body)
	}
	request("POST", messages, member, map[string]string{"body": "changed", "clientId": "member-retry"}, 409)
	request("POST", messages, owner, map[string]string{"body": "another", "clientId": "member-retry"}, 201)
	latest := request("GET", messages+"?limit=1", owner, nil, 200)
	var page struct {
		Messages   []struct{ Body string }
		NextBefore string
	}
	if err := json.Unmarshal(latest.Body.Bytes(), &page); err != nil ||
		len(page.Messages) != 1 || page.Messages[0].Body != "another" || page.NextBefore == "" {
		t.Fatalf("latest page=%s %v", latest.Body, err)
	}
	older := request("GET", messages+"?limit=1&before="+url.QueryEscape(page.NextBefore), owner, nil, 200)
	if err := json.Unmarshal(older.Body.Bytes(), &page); err != nil ||
		len(page.Messages) != 1 || page.Messages[0].Body != "plain <text>" || page.NextBefore != "" {
		t.Fatalf("older page=%s %v", older.Body, err)
	}
	request("GET", messages+"?before="+uuid.NewString(), owner, nil, 404)

	workspaces := "/v1/orgs/" + a.org + "/workspaces"
	wsRes := request("POST", workspaces, owner, nil, 201)
	var ws domain.Workspace
	if err := json.Unmarshal(wsRes.Body.Bytes(), &ws); err != nil {
		t.Fatal(err)
	}
	privateFile := workspaces + "/" + ws.ID + "/content?path=brief.md"
	if res := putContent(t, router, privateFile, owner, []byte("original brief")); res.Code != 204 {
		t.Fatalf("seed private file: %d %s", res.Code, res.Body)
	}
	if res := putContent(t, router, workspaces+"/"+ws.ID+"/content?path=annex.md", owner, []byte("second result")); res.Code != 204 {
		t.Fatalf("seed second file: %d %s", res.Code, res.Body)
	}
	artifacts := thread + "/artifacts"
	sourceRunID := ""
	if runs != nil {
		sourceRunID = runs.seed(ws.ID, "brief.md", "daily-brief")
		request("POST", artifacts, owner, map[string]string{
			"workspaceId": ws.ID, "path": "annex.md", "runId": sourceRunID, "clientId": "mismatched-run-path",
		}, 404)
	}
	in := map[string]string{"workspaceId": ws.ID, "path": "brief.md", "clientId": "share-brief"}
	request("POST", artifacts, member, in, 404)
	request("POST", artifacts, owner, map[string]string{"workspaceId": ws.ID, "path": "../brief.md", "clientId": "unsafe-path"}, 400)
	request("POST", artifacts, owner, map[string]string{"workspaceId": ws.ID, "path": "brief.md", "runId": uuid.NewString(), "clientId": "invalid-run"}, 404)
	if sourceRunID != "" {
		in["runId"] = sourceRunID
	}
	volumes.interrupt = true
	request("POST", artifacts, owner, in, 500)
	if res := request("GET", artifacts, owner, nil, 200); res.Body.String() != "{\"artifacts\":[]}\n" {
		t.Fatalf("unacknowledged copy was published: %s", res.Body)
	}
	shared := request("POST", artifacts, owner, in, 201)
	if replay := request("POST", artifacts, owner, in, 201); replay.Body.String() != shared.Body.String() {
		t.Fatalf("response retry returned a different artifact: %s vs %s", replay.Body, shared.Body)
	}
	request("POST", artifacts, owner, map[string]string{
		"workspaceId": ws.ID, "path": "annex.md", "clientId": "share-brief",
	}, 409)
	var artifact struct {
		Artifact struct{ ID, Name, SourceAuthorId, SourceWorkspaceId, SourcePath, SourceRunId string }
	}
	if err := json.Unmarshal(shared.Body.Bytes(), &artifact); err != nil ||
		artifact.Artifact.Name != "brief.md" || artifact.Artifact.SourcePath != "brief.md" ||
		artifact.Artifact.SourceAuthorId != a.owner || artifact.Artifact.SourceWorkspaceId != ws.ID ||
		artifact.Artifact.SourceRunId != sourceRunID {
		t.Fatalf("shared=%s %v", shared.Body, err)
	}
	secondInput := map[string]string{"workspaceId": ws.ID, "path": "annex.md", "clientId": "share-annex"}
	if runs != nil {
		secondInput["runId"] = runs.seed(ws.ID, "annex.md", "csv-summary")
	}
	volumes.competingUpload = true
	secondArtifact := request("POST", artifacts, owner, secondInput, 201)
	var concurrentArtifact struct{ Artifact struct{ ID string } }
	if err := json.Unmarshal(secondArtifact.Body.Bytes(), &concurrentArtifact); err != nil {
		t.Fatal(err)
	}
	stored := request("GET", artifacts+"/"+concurrentArtifact.Artifact.ID+"/content", member, nil, 200)
	if stored.Body.String() != "first writer" {
		t.Fatalf("conflicted upload replaced the first copy: %s", stored.Body)
	}
	if runs != nil && (!strings.Contains(secondArtifact.Body.String(), secondInput["runId"]) ||
		!strings.Contains(secondArtifact.Body.String(), "csv-summary")) {
		t.Fatalf("second result provenance: %s", secondArtifact.Body)
	}
	entries, err := volumes.ListFiles(t.Context(), "collaboration-"+id, a.org, "")
	if err != nil || len(entries) != 2 {
		t.Fatalf("room volume contains %d files after two shares and retries: %+v (%v)", len(entries), entries, err)
	}
	download := artifacts + "/" + artifact.Artifact.ID + "/content"
	request("GET", artifacts+"/"+uuid.NewString()+"/content", member, nil, 404)
	request("GET", privateFile, member, nil, 404)
	if res := putContent(t, router, privateFile, owner, []byte("changed source")); res.Code != 204 {
		t.Fatalf("edit private file: %d %s", res.Code, res.Body)
	}
	router = newRouter()
	if res := request("GET", download, member, nil, 200); res.Body.String() != "original brief" ||
		!strings.HasPrefix(res.Header().Get("Content-Disposition"), "attachment") ||
		res.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("shared content: %s %v", res.Body, res.Header())
	}
	if res := request("GET", artifacts, member, nil, 200); !strings.Contains(res.Body.String(), "annex.md") {
		t.Fatal(res.Body.String())
	}
	request("GET", foreign+"/"+id+"/artifacts/"+artifact.Artifact.ID+"/content", outsider, nil, 404)
	request("DELETE", thread+"/members/"+a.owner, owner, nil, 409)
	request("DELETE", thread+"/members/"+a.member, owner, nil, 204)
	if res := request("GET", base, member, nil, 200); res.Body.String() != "{\"rooms\":[]}\n" {
		t.Fatal(res.Body.String())
	}
	request("GET", messages, member, nil, 404)
	request("POST", messages, member, map[string]string{"body": "late", "clientId": "after-removal"}, 404)
	request("GET", artifacts, member, nil, 404)
	request("GET", download, member, nil, 404)
	return id
}
