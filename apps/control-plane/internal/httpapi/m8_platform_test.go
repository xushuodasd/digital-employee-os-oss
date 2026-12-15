package httpapi

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

const platformOrgID = "00000000-0000-0000-0000-000000000020"

func TestPlatformAppStatusAPI(t *testing.T) {
	router, manager := newTestRouter()
	platformToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000020", OrgID: platformOrgID, Roles: []string{"platform"},
	})
	if err != nil {
		t.Fatalf("issue platform: %v", err)
	}
	ownerToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000002", OrgID: demoOrgID, Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue owner: %v", err)
	}

	list := doJSON(t, router, http.MethodGet, "/v1/platform/apps", platformToken, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("platform list status = %d: %s", list.Code, list.Body.String())
	}
	var listBody struct {
		Items []domain.App `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("decode platform list: %v", err)
	}
	isBidRadar := func(app domain.App) bool { return app.ID == "bid-radar" }
	if !slices.ContainsFunc(listBody.Items, isBidRadar) {
		t.Fatal("bid-radar missing from platform catalog")
	}

	ownerList := doJSON(t, router, http.MethodGet, "/v1/platform/apps", ownerToken, "", nil)
	if ownerList.Code != http.StatusForbidden {
		t.Fatalf("owner platform list status = %d", ownerList.Code)
	}

	hidden := doJSON(t, router, http.MethodPut, "/v1/platform/apps/bid-radar/status", platformToken, "",
		map[string]any{"status": "hidden"})
	if hidden.Code != http.StatusOK {
		t.Fatalf("hide status = %d: %s", hidden.Code, hidden.Body.String())
	}
	var hiddenApp domain.App
	if err := json.Unmarshal(hidden.Body.Bytes(), &hiddenApp); err != nil {
		t.Fatalf("decode hidden app: %v", err)
	}
	if hiddenApp.Status != "hidden" {
		t.Fatalf("hidden app status = %s", hiddenApp.Status)
	}

	tenantApps := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/apps", ownerToken, "", nil)
	if tenantApps.Code != http.StatusOK {
		t.Fatalf("tenant apps status = %d", tenantApps.Code)
	}
	var tenantBody struct {
		Items []domain.App `json:"items"`
	}
	if err := json.Unmarshal(tenantApps.Body.Bytes(), &tenantBody); err != nil {
		t.Fatalf("decode tenant apps: %v", err)
	}
	if slices.ContainsFunc(tenantBody.Items, isBidRadar) {
		t.Fatal("hidden bid-radar is visible in tenant catalog")
	}

	install := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", ownerToken,
		"hidden-install", map[string]any{"version": "1.1.0", "scopes": []string{"bid.read"}})
	if install.Code != http.StatusNotFound {
		t.Fatalf("install hidden app status = %d", install.Code)
	}

	invalid := doJSON(t, router, http.MethodPut, "/v1/platform/apps/bid-radar/status", platformToken, "",
		map[string]any{"status": "deleted"})
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid status = %d", invalid.Code)
	}

	published := doJSON(t, router, http.MethodPut, "/v1/platform/apps/bid-radar/status", platformToken, "",
		map[string]any{"status": "published"})
	if published.Code != http.StatusOK {
		t.Fatalf("publish status = %d: %s", published.Code, published.Body.String())
	}
}
