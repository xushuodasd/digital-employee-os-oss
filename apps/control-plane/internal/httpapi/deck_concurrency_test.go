package httpapi

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestDeckSaveConcurrency(t *testing.T) {
	router, _ := newTestRouter()
	checkDeckSaveConcurrency(t, router)
}

func TestPostgresDeckSaveConcurrency(t *testing.T) {
	router, pool := setupPostgresDAST(t)
	deckID := checkDeckSaveConcurrency(t, router)
	var created, updated int
	err := pool.QueryRow(context.Background(), `
		SELECT count(*) FILTER (WHERE action = 'deck.create'),
		       count(*) FILTER (WHERE action = 'deck.update')
		FROM audit_log WHERE org_id = $1 AND resource_type = 'deck' AND resource_id = $2
	`, demoOrgID, deckID).Scan(&created, &updated)
	if err != nil || created != 1 || updated != 1 {
		t.Fatalf("deck audit counts: %d create, %d update, error %v", created, updated, err)
	}
}

func checkDeckSaveConcurrency(t *testing.T, router http.Handler) string {
	t.Helper()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	other := login(t, router, "other@deos.local", "other1234")
	decks := "/v1/orgs/" + owner.User.OrgID + "/decks"
	const clientKey = "deck-concurrent-retry"
	firstBody := `{"title":"   交付复盘 ","slides":[{"title":" 进展","bullets":[" 已完成 ",""]}]}`
	sameBody := `{"title":"交付复盘","theme":"default","slides":[{"title":"进展","bullets":["已完成"],"layout":"content"}]}`
	results := concurrentDeckRequests(
		func() *httptest.ResponseRecorder {
			return deckWrite(router, http.MethodPost, decks, owner.Token, clientKey, "", firstBody)
		},
		func() *httptest.ResponseRecorder {
			return deckWrite(router, http.MethodPost, decks, owner.Token, clientKey, "", sameBody)
		},
	)
	var initial, replay domain.Deck
	readCatalogResponse(t, results[0], http.StatusCreated, &initial)
	readCatalogResponse(t, results[1], http.StatusCreated, &replay)
	if !bytes.Equal(results[0].Body.Bytes(), results[1].Body.Bytes()) {
		t.Fatalf("duplicated creation returned different receipts: %q and %q", initial.ID, replay.ID)
	}
	if len(initial.Slides) != 1 || initial.Slides[0].ID == "" || initial.Version != 1 {
		t.Fatalf("generated slide ID and version missing: %+v", initial)
	}

	readCatalogResponse(t, deckWrite(router, http.MethodPost, decks, owner.Token, clientKey, "",
		`{"title":"另一个文稿"}`), http.StatusConflict, nil)
	readCatalogResponse(t, deckWrite(router, http.MethodPost, decks, owner.Token, strings.Repeat("x", 129), "",
		firstBody), http.StatusBadRequest, nil)

	var separated domain.Deck
	readCatalogResponse(t, deckWrite(router, http.MethodPost, decks, viewer.Token, clientKey, "",
		`{"title":"不同账号同一个键"}`), http.StatusCreated, &separated)
	if separated.ID == initial.ID {
		t.Fatal("idempotency replay crossed account boundary")
	}
	readCatalogResponse(t, deckWrite(router, http.MethodPost, "/v1/orgs/"+other.User.OrgID+"/decks",
		other.Token, clientKey, "", sameBody), http.StatusCreated, &separated)
	if separated.ID == initial.ID {
		t.Fatal("idempotency replay crossed tenant boundary")
	}

	installPath := "/v1/orgs/" + owner.User.OrgID + "/apps/official-presentation/install"
	installBody := map[string]any{"version": "1.0.0", "scopes": []string{"app.open"}}
	readCatalogResponse(t, doJSON(t, router, http.MethodPost, installPath, owner.Token, clientKey, installBody),
		http.StatusCreated, nil)

	deckPath := decks + "/" + initial.ID
	detail := doJSON(t, router, http.MethodGet, deckPath, owner.Token, "", nil)
	readCatalogResponse(t, detail, http.StatusOK, nil)
	if etag := detail.Header().Get("ETag"); etag != `"1"` {
		t.Fatalf("initial deck ETag = %q, want a quoted version", etag)
	}
	updates := concurrentDeckRequests(
		func() *httptest.ResponseRecorder {
			return deckWrite(router, http.MethodPut, deckPath, owner.Token, "", `"1"`, `{"title":"版本甲"}`)
		},
		func() *httptest.ResponseRecorder {
			return deckWrite(router, http.MethodPut, deckPath, viewer.Token, "", `"1"`, `{"title":"版本乙"}`)
		},
	)
	if updates[1].Code == http.StatusOK {
		updates[0], updates[1] = updates[1], updates[0]
	}
	var winner, persisted domain.Deck
	readCatalogResponse(t, updates[0], http.StatusOK, &winner)
	readCatalogResponse(t, updates[1], http.StatusPreconditionFailed, nil)
	readCatalogResponse(t, doJSON(t, router, http.MethodGet, deckPath, owner.Token, "", nil),
		http.StatusOK, &persisted)
	if winner.Version != 2 || persisted.Version != 2 || persisted.Title != winner.Title {
		t.Fatalf("losing edit changed stored deck: winner=%+v, stored=%+v", winner, persisted)
	}
	readCatalogResponse(t, deckWrite(router, http.MethodPut, deckPath, owner.Token, "", `W/"2"`, sameBody),
		http.StatusBadRequest, nil)

	retry := deckWrite(router, http.MethodPost, decks, owner.Token, clientKey, "", sameBody)
	readCatalogResponse(t, retry, http.StatusCreated, nil)
	if !bytes.Equal(retry.Body.Bytes(), results[0].Body.Bytes()) {
		t.Fatal("retry after an edit did not return the original creation receipt")
	}
	foreignDeck := "/v1/orgs/" + other.User.OrgID + "/decks/" + initial.ID
	readCatalogResponse(t, deckWrite(router, http.MethodPut, foreignDeck, other.Token, "", `"1"`, sameBody),
		http.StatusNotFound, nil)
	return initial.ID
}

func concurrentDeckRequests(first, second func() *httptest.ResponseRecorder) [2]*httptest.ResponseRecorder {
	var results [2]*httptest.ResponseRecorder
	var pending sync.WaitGroup
	start := make(chan struct{})
	for index, send := range []func() *httptest.ResponseRecorder{first, second} {
		pending.Go(func() {
			<-start
			results[index] = send()
		})
	}
	close(start)
	pending.Wait()
	return results
}

func deckWrite(router http.Handler, method, path, token, key, match, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+token)
	if key != "" {
		request.Header.Set("Idempotency-Key", key)
	}
	if match != "" {
		request.Header.Set("If-Match", match)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	return recorder
}
