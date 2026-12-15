package httpapi

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestMaliciousInputsAreStoredSafely(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	payloads := []string{
		`<script>alert("xss")</script>`,
		`' OR 1=1 --`,
		`../../etc/passwd`,
		`${jndi:ldap://127.0.0.1/a}`,
	}
	for _, payload := range payloads {
		t.Run(payload, func(t *testing.T) {
			deck := doJSON(t, router, http.MethodPost, base+"/decks", owner.Token, "", map[string]any{
				"title": payload,
				"theme": "minimal",
				"slides": []map[string]any{
					{"id": "s1", "title": payload, "bullets": []string{payload}},
				},
			})
			if deck.Code != http.StatusCreated {
				t.Fatalf("create deck = %d: %s", deck.Code, deck.Body.String())
			}
			if strings.Contains(deck.Body.String(), "</script>") {
				t.Fatalf("deck response contains raw script tag")
			}
			var created domain.Deck
			if err := json.Unmarshal(deck.Body.Bytes(), &created); err != nil {
				t.Fatalf("decode deck: %v", err)
			}
			if created.Title != payload {
				t.Fatalf("deck title = %q, want %q", created.Title, payload)
			}

			approval := doJSON(t, router, http.MethodPost, base+"/approvals", owner.Token, "", map[string]any{
				"title":     payload,
				"summary":   payload,
				"approvers": []string{viewerID},
			})
			if approval.Code != http.StatusCreated {
				t.Fatalf("create approval = %d: %s", approval.Code, approval.Body.String())
			}
			var createdApproval domain.Approval
			if err := json.Unmarshal(approval.Body.Bytes(), &createdApproval); err != nil {
				t.Fatalf("decode approval: %v", err)
			}
			if createdApproval.Title != payload {
				t.Fatalf("approval title = %q, want %q", createdApproval.Title, payload)
			}

			bids := doJSON(t, router, http.MethodGet, base+"/bids?q="+url.QueryEscape(payload), owner.Token, "", nil)
			if bids.Code != http.StatusOK {
				t.Fatalf("bid query = %d: %s", bids.Code, bids.Body.String())
			}
			if strings.Contains(bids.Body.String(), "SQL") || strings.Contains(bids.Body.String(), "syntax error") {
				t.Fatalf("bid query leaked database error: %s", bids.Body.String())
			}
		})
	}
}
