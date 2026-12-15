package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/bidmatch"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type bidFollowRequest struct {
	Status string `json:"status"`
	Note   string `json:"note"`
}

func (m *appHandlers) listBids(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}

	limit := parseIntDefault(r.URL.Query().Get("limit"), 50)
	offset := parseIntDefault(r.URL.Query().Get("offset"), 0)
	if limit < 1 || limit > 200 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 200", traceIDFrom(r.Context()))
		return
	}
	if offset < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "offset must be non-negative", traceIDFrom(r.Context()))
		return
	}

	notices, err := m.store.ListBidNotices(r.Context(), 500)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	profile, err := m.loadBidProfile(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	follows, err := m.store.GetBidFollows(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}

	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("query")))
	level := strings.TrimSpace(r.URL.Query().Get("level"))
	now := time.Now().UTC()

	items := make([]domain.BidListItem, 0, len(notices))
	for _, notice := range notices {
		if query != "" && !bidMatchesQuery(notice, query) {
			continue
		}
		match := bidmatch.Score(notice, profile, now)
		if level != "" && match.Level != level {
			continue
		}
		items = append(items, buildBidListItem(notice, match, follows[notice.ID]))
	}

	total := len(items)
	if offset >= total {
		items = []domain.BidListItem{}
	} else {
		end := min(offset+limit, total)
		items = items[offset:end]
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items":  items,
		"total":  total,
		"limit":  limit,
		"offset": offset,
		"profile": map[string]any{
			"keywords": profile.Keywords,
			"regions":  profile.Regions,
		},
	})
}

func (m *appHandlers) getBid(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}

	notice, err := m.store.GetBidNotice(r.Context(), r.PathValue("bidId"))
	if err != nil {
		m.writeStoreError(w, r, err, "BID_NOT_FOUND")
		return
	}
	profile, err := m.loadBidProfile(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	follows, err := m.store.GetBidFollows(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}

	match := bidmatch.Score(notice, profile, time.Now().UTC())
	writeJSON(w, http.StatusOK, buildBidListItem(notice, match, follows[notice.ID]))
}

func (m *appHandlers) followBid(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBidFollow)) {
		return
	}

	var req bidFollowRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.Status = strings.TrimSpace(req.Status)
	if req.Status != "following" && req.Status != "ignored" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "status must be following or ignored", traceIDFrom(r.Context()))
		return
	}
	req.Note = strings.TrimSpace(req.Note)
	if len([]rune(req.Note)) > 500 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "note is too long", traceIDFrom(r.Context()))
		return
	}

	follow, err := m.store.UpsertBidFollow(r.Context(), orgID, r.PathValue("bidId"), req.Status, req.Note)
	if err != nil {
		m.writeStoreError(w, r, err, "BID_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, follow)
}

func (m *appHandlers) unfollowBid(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBidFollow)) {
		return
	}
	if err := m.store.DeleteBidFollow(r.Context(), orgID, r.PathValue("bidId")); err != nil {
		m.writeStoreError(w, r, err, "FOLLOW_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *appHandlers) loadBidProfile(ctx context.Context, orgID string) (domain.BidProfile, error) {
	profile, err := m.store.GetBidProfile(ctx, orgID)
	if errors.Is(err, store.ErrNotFound) {
		return bidmatch.DefaultProfile(orgID), nil
	}
	return profile, err
}

func bidMatchesQuery(notice domain.BidNotice, query string) bool {
	haystack := strings.ToLower(
		notice.Title + " " + notice.Buyer + " " + notice.Region + " " +
			notice.NoticeType + " " + notice.Summary,
	)
	return strings.Contains(haystack, query)
}

func buildBidListItem(
	notice domain.BidNotice,
	match domain.BidMatch,
	follow domain.BidFollow,
) domain.BidListItem {
	item := domain.BidListItem{BidNotice: notice, Match: match}
	if follow.Status != "" {
		item.FollowStatus = follow.Status
		item.Followed = follow.Status == "following"
		item.FollowNote = follow.Note
		updatedAt := follow.UpdatedAt
		item.FollowedAt = &updatedAt
	}
	return item
}
