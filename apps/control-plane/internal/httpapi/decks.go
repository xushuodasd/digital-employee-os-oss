package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type deckBody struct {
	Title  string             `json:"title"`
	Theme  string             `json:"theme"`
	Slides []domain.DeckSlide `json:"slides"`
}

func (m *appHandlers) listDecks(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 20)
	if limit < 1 || limit > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 100", traceIDFrom(r.Context()))
		return
	}
	decks, err := m.store.ListDecks(r.Context(), orgID, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": decks})
}

func (m *appHandlers) getDeck(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	deck, err := m.store.GetDeck(r.Context(), orgID, r.PathValue("deckId"))
	if err != nil {
		m.writeStoreError(w, r, err, "DECK_NOT_FOUND")
		return
	}
	writeDeck(w, http.StatusOK, deck)
}

func (m *appHandlers) createDeck(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionDeckWrite)) {
		return
	}
	input, err := decodeDeckBody(w, r)
	if err != nil {
		return
	}
	if values := r.Header.Values("Idempotency-Key"); len(values) != 0 {
		if len(values) != 1 || !deckCreateKeyPattern.MatchString(values[0]) {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"Idempotency-Key must contain 1-128 letters, digits, dots, underscores, colons or hyphens",
				traceIDFrom(r.Context()))
			return
		}
		input.CreateKey = values[0]
	}
	deck, err := m.store.CreateDeck(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), input,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	writeDeck(w, http.StatusCreated, deck)
}

func (m *appHandlers) updateDeck(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionDeckWrite)) {
		return
	}
	input, err := decodeDeckBody(w, r)
	if err != nil {
		return
	}
	if version, valid := deckExpectedVersion(r.Header.Values("If-Match")); valid {
		input.ExpectedVersion = version
	} else {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"If-Match must be a single quoted deck version", traceIDFrom(r.Context()))
		return
	}
	deck, err := m.store.UpdateDeck(
		r.Context(), orgID, r.PathValue("deckId"), claims.Subject,
		traceIDFrom(r.Context()), input,
	)
	if errors.Is(err, store.ErrVersionConflict) {
		writeError(w, http.StatusPreconditionFailed, "VERSION_CONFLICT",
			"deck version does not match the current version", traceIDFrom(r.Context()))
		return
	}
	if err != nil {
		m.writeStoreError(w, r, err, "DECK_NOT_FOUND")
		return
	}
	writeDeck(w, http.StatusOK, deck)
}

var deckCreateKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)

func deckExpectedVersion(values []string) (int, bool) {
	if len(values) == 0 {
		return 0, true
	}
	if len(values) != 1 {
		return 0, false
	}
	match := strings.TrimSpace(values[0])
	if len(match) < 3 || match[0] != '"' || match[len(match)-1] != '"' {
		return 0, false
	}
	version, err := strconv.ParseInt(match[1:len(match)-1], 10, 32)
	return int(version), err == nil && version > 0 && deckETag(int(version)) == match
}

func deckETag(version int) string {
	return strconv.Quote(strconv.Itoa(version))
}

func writeDeck(w http.ResponseWriter, status int, deck domain.Deck) {
	w.Header().Set("ETag", deckETag(deck.Version))
	writeJSON(w, status, deck)
}

func decodeDeckBody(w http.ResponseWriter, r *http.Request) (domain.DeckInput, error) {
	var body deckBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return domain.DeckInput{}, err
	}

	body.Title = strings.TrimSpace(body.Title)
	if body.Title == "" || len([]rune(body.Title)) > 120 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title must be 1-120 characters", traceIDFrom(r.Context()))
		return domain.DeckInput{}, errInvalidDeck
	}
	if body.Theme == "" {
		body.Theme = "default"
	}
	if body.Theme != "default" && body.Theme != "dark" && body.Theme != "minimal" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "unknown theme", traceIDFrom(r.Context()))
		return domain.DeckInput{}, errInvalidDeck
	}
	if len(body.Slides) > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "too many slides", traceIDFrom(r.Context()))
		return domain.DeckInput{}, errInvalidDeck
	}

	seen := make(map[string]bool)
	slides := make([]domain.DeckSlide, 0, len(body.Slides))
	for _, slide := range body.Slides {
		slide.ID = strings.TrimSpace(slide.ID)
		if seen[slide.ID] {
			// A generated ID is part of the receipt, not the request fingerprint.
			slide.ID = ""
		} else if slide.ID != "" {
			seen[slide.ID] = true
		}
		slide.Title = strings.TrimSpace(slide.Title)
		if len([]rune(slide.Title)) > 200 {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "slide title is too long", traceIDFrom(r.Context()))
			return domain.DeckInput{}, errInvalidDeck
		}
		if slide.Layout == "" {
			slide.Layout = "content"
		}
		if len([]rune(slide.Layout)) > 20 {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "slide layout is too long", traceIDFrom(r.Context()))
			return domain.DeckInput{}, errInvalidDeck
		}
		if len([]rune(slide.Notes)) > 1000 {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "slide notes are too long", traceIDFrom(r.Context()))
			return domain.DeckInput{}, errInvalidDeck
		}
		if len(slide.Bullets) > 12 {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "too many bullets", traceIDFrom(r.Context()))
			return domain.DeckInput{}, errInvalidDeck
		}
		bullets := make([]string, 0, len(slide.Bullets))
		for _, bullet := range slide.Bullets {
			bullet = strings.TrimSpace(bullet)
			if bullet == "" {
				continue
			}
			if len([]rune(bullet)) > 300 {
				writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "bullet is too long", traceIDFrom(r.Context()))
				return domain.DeckInput{}, errInvalidDeck
			}
			bullets = append(bullets, bullet)
		}
		slide.Bullets = bullets
		slides = append(slides, slide)
	}

	return domain.DeckInput{Title: body.Title, Theme: body.Theme, Slides: slides}, nil
}

var errInvalidDeck = errors.New("invalid deck")
