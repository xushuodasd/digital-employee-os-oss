package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestUserNotificationsCursorAndMarkRead(t *testing.T) {
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"完成"}}]}`))
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID

	create := doJSON(t, router, http.MethodPost, base+"/desktop/tasks", token, "", map[string]any{
		"input": "写一份简报",
	})
	if create.Code != http.StatusAccepted {
		t.Fatalf("create task = %d: %s", create.Code, create.Body.String())
	}
	var task domain.DesktopTask
	if err := json.Unmarshal(create.Body.Bytes(), &task); err != nil {
		t.Fatalf("decode task: %v", err)
	}
	final := waitDesktopTask(t, router, token, base+"/desktop", task.ID, 3*time.Second)
	if final.Status != domain.DesktopTaskSucceeded {
		t.Fatalf("task = %+v", final)
	}

	listed := doJSON(t, router, http.MethodGet, base+"/notifications?limit=10", token, "", nil)
	var feed struct {
		Items      []domain.UserNotification `json:"items"`
		NextCursor string                    `json:"nextCursor"`
	}
	if listed.Code != http.StatusOK || json.Unmarshal(listed.Body.Bytes(), &feed) != nil || len(feed.Items) == 0 {
		t.Fatalf("list notifications = %d: %s", listed.Code, listed.Body.String())
	}
	if feed.Items[0].Kind != domain.NotificationTaskSucceeded || feed.Items[0].TaskID != task.ID || feed.Items[0].Read {
		t.Fatalf("notification = %+v", feed.Items[0])
	}
	if feed.Items[0].ArtifactPath == "" {
		t.Fatalf("expected artifact path, got %+v", feed.Items[0])
	}

	marked := doJSON(t, router, http.MethodPost, base+"/notifications/read", token, "", map[string]any{
		"ids": []string{feed.Items[0].ID},
	})
	if marked.Code != http.StatusOK {
		t.Fatalf("mark read = %d: %s", marked.Code, marked.Body.String())
	}
	again := doJSON(t, router, http.MethodPost, base+"/notifications/read", token, "", map[string]any{
		"ids": []string{feed.Items[0].ID},
	})
	var againBody struct {
		Marked int `json:"marked"`
	}
	if again.Code != http.StatusOK || json.Unmarshal(again.Body.Bytes(), &againBody) != nil || againBody.Marked != 0 {
		t.Fatalf("idempotent mark = %d: %s", again.Code, again.Body.String())
	}

	relisted := doJSON(t, router, http.MethodGet, base+"/notifications?limit=10", token, "", nil)
	if relisted.Code != http.StatusOK || json.Unmarshal(relisted.Body.Bytes(), &feed) != nil {
		t.Fatalf("relist = %d: %s", relisted.Code, relisted.Body.String())
	}
	if !feed.Items[0].Read {
		t.Fatalf("expected read notification: %+v", feed.Items[0])
	}

	peer := login(t, router, "viewer@deos.local", "viewer1234")
	peerList := doJSON(t, router, http.MethodGet, base+"/notifications", peer.Token, "", nil)
	var peerFeed struct {
		Items []domain.UserNotification `json:"items"`
	}
	if peerList.Code != http.StatusOK || json.Unmarshal(peerList.Body.Bytes(), &peerFeed) != nil {
		t.Fatalf("peer list = %d: %s", peerList.Code, peerList.Body.String())
	}
	for _, item := range peerFeed.Items {
		if item.TaskID == task.ID {
			t.Fatalf("peer saw owner notification: %+v", item)
		}
	}
}
