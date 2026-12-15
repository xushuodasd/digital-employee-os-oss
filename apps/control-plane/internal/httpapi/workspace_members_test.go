package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

func TestTeamWorkspaceMembershipMatrix(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	router, manager, _ := newDesktopTestRouter(t, WithWorkspaceRuntime(nil, volumes, workspace.Profile{}, "", ""))
	owner := issueDesktopToken(t, manager, desktopUserID, "owner")
	viewer := issueDesktopToken(t, manager, "00000000-0000-0000-0000-000000000003", "viewer")
	base := "/v1/orgs/" + demoOrgID + "/workspaces"

	created := doJSON(t, router, http.MethodPost, base, owner, "", map[string]any{"kind": "team"})
	if created.Code != http.StatusCreated {
		t.Fatalf("create team workspace = %d: %s", created.Code, created.Body.String())
	}
	var ws domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &ws); err != nil || ws.Kind != domain.WorkspaceKindTeam {
		t.Fatalf("workspace = %+v err=%v", ws, err)
	}

	denied := doJSON(t, router, http.MethodGet, base+"/"+ws.ID+"/files", viewer, "", nil)
	if denied.Code != http.StatusNotFound {
		t.Fatalf("non-member files = %d, want 404", denied.Code)
	}
	content := base + "/" + ws.ID + "/content?path=shared.txt"
	if deniedUpload := putContent(t, router, content, viewer, []byte("denied")); deniedUpload.Code != http.StatusNotFound {
		t.Fatalf("non-member upload=%d %s", deniedUpload.Code, deniedUpload.Body.String())
	}
	if len(volumes.Views) != 0 {
		t.Fatal("denied requests provisioned a volume")
	}
	deniedGet := doJSON(t, router, http.MethodGet, base+"/"+ws.ID, viewer, "", nil)
	if deniedGet.Code != http.StatusNotFound {
		t.Fatalf("non-member get = %d, want 404", deniedGet.Code)
	}

	added := doJSON(t, router, http.MethodPost, base+"/"+ws.ID+"/members", owner, "", map[string]any{
		"userId": "00000000-0000-0000-0000-000000000003",
		"role":   "member",
	})
	if added.Code != http.StatusCreated {
		t.Fatalf("add member = %d: %s", added.Code, added.Body.String())
	}
	allowed := doJSON(t, router, http.MethodGet, base+"/"+ws.ID, viewer, "", nil)
	if allowed.Code != http.StatusOK {
		t.Fatalf("member get = %d: %s", allowed.Code, allowed.Body.String())
	}

	firstUpload := putContent(t, router, content, viewer, []byte("shared notes"))
	if firstUpload.Code != http.StatusNoContent {
		t.Fatalf("member first upload=%d %s", firstUpload.Code, firstUpload.Body.String())
	}
	list := doJSON(t, router, http.MethodGet, base+"/"+ws.ID+"/files", owner, "", nil)
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), "shared.txt") {
		t.Fatalf("owner files=%d %s", list.Code, list.Body.String())
	}

	removed := doJSON(t, router, http.MethodDelete,
		base+"/"+ws.ID+"/members/00000000-0000-0000-0000-000000000003", owner, "", nil)
	if removed.Code != http.StatusNoContent {
		t.Fatalf("remove member = %d: %s", removed.Code, removed.Body.String())
	}
	after := doJSON(t, router, http.MethodGet, base+"/"+ws.ID, viewer, "", nil)
	if after.Code != http.StatusNotFound {
		t.Fatalf("revoked member get = %d, want 404", after.Code)
	}

	if deniedUpload := putContent(t, router, content, viewer, []byte("revoked")); deniedUpload.Code != http.StatusNotFound {
		t.Fatalf("revoked member upload=%d %s", deniedUpload.Code, deniedUpload.Body.String())
	}

	other := login(t, router, "other@deos.local", "other1234")
	cross := doJSON(t, router, http.MethodGet, base+"/"+ws.ID, other.Token, "", nil)
	if cross.Code != http.StatusForbidden {
		t.Fatalf("cross-org get = %d, want 403", cross.Code)
	}
	if crossUpload := putContent(t, router, content, other.Token, []byte("cross org")); crossUpload.Code != http.StatusForbidden {
		t.Fatalf("cross-org upload=%d %s", crossUpload.Code, crossUpload.Body.String())
	}
}

func TestTeamWorkspaceLastOwnerCannotBeDemotedOrRemoved(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	owner := issueDesktopToken(t, manager, desktopUserID, "owner")
	const viewerID = "00000000-0000-0000-0000-000000000003"
	viewer := issueDesktopToken(t, manager, viewerID, "viewer")
	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	created := doJSON(t, router, http.MethodPost, base, owner, "", map[string]string{"kind": "team"})
	if created.Code != http.StatusCreated {
		t.Fatalf("create team workspace = %d: %s", created.Code, created.Body.String())
	}
	var ws domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &ws); err != nil {
		t.Fatal(err)
	}
	members := base + "/" + ws.ID + "/members"
	demotion := map[string]string{"userId": desktopUserID, "role": domain.WorkspaceMemberRoleMember}
	result := doJSON(t, router, http.MethodPost, members, owner, "", demotion)
	if result.Code != http.StatusConflict || !strings.Contains(result.Body.String(), `"code":"CONFLICT"`) {
		t.Fatalf("demote sole owner = %d: %s", result.Code, result.Body.String())
	}
	removed := doJSON(t, router, http.MethodDelete, members+"/"+desktopUserID, owner, "", nil)
	if removed.Code != http.StatusConflict {
		t.Fatalf("remove sole owner = %d: %s", removed.Code, removed.Body.String())
	}
	foreign := doJSON(t, router, http.MethodPost, members, owner, "", map[string]string{
		"userId": "00000000-0000-0000-0000-000000000011",
		"role":   domain.WorkspaceMemberRoleOwner,
	})
	if foreign.Code != http.StatusNotFound {
		t.Fatalf("grant owner to foreign tenant user = %d: %s", foreign.Code, foreign.Body.String())
	}
	added := doJSON(t, router, http.MethodPost, members, owner, "", map[string]string{
		"userId": viewerID,
		"role":   domain.WorkspaceMemberRoleOwner,
	})
	if added.Code != http.StatusCreated {
		t.Fatalf("add second owner = %d: %s", added.Code, added.Body.String())
	}
	demoted := doJSON(t, router, http.MethodPost, members, owner, "", demotion)
	var member domain.WorkspaceMembership
	if err := json.Unmarshal(demoted.Body.Bytes(), &member); err != nil || demoted.Code != http.StatusCreated || member.Role != domain.WorkspaceMemberRoleMember {
		t.Fatalf("demote with a second owner = %d: %s", demoted.Code, demoted.Body.String())
	}
	denied := doJSON(t, router, http.MethodDelete, members+"/"+viewerID, owner, "", nil)
	if denied.Code != http.StatusForbidden {
		t.Fatalf("remove by demoted member = %d: %s", denied.Code, denied.Body.String())
	}
	allowed := doJSON(t, router, http.MethodDelete, members+"/"+desktopUserID, viewer, "", nil)
	if allowed.Code != http.StatusNoContent {
		t.Fatalf("remove by remaining owner = %d: %s", allowed.Code, allowed.Body.String())
	}
}
