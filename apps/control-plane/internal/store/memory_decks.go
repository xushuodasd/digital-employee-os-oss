package store

import (
	"context"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

type memoryDeckCreateScope struct{ orgID, actorID, key string }

type memoryDeckCreateReceipt struct {
	hash string
	deck domain.Deck
}

func (m *Memory) seedDecks() {
	now := time.Now().UTC()
	deck := domain.Deck{
		OrgID: "00000000-0000-0000-0000-000000000001",
		ID:    "00000000-0000-0000-0000-0000000000d1",
		Title: "2026 Q4 标讯复盘",
		Theme: "default",
		Slides: []domain.DeckSlide{
			{
				ID: "s1", Title: "2026 Q4 标讯复盘", Layout: "cover",
				Bullets: []string{"销售增长 · 第 47 周", "数据来源：中国政府采购网"},
			},
			{
				ID: "s2", Title: "本周关键标讯", Layout: "chart",
				Bullets: []string{"新增 12 条标讯", "3 条高匹配", "浙江政务云项目预算 860 万"},
			},
			{
				ID: "s3", Title: "商机跟进建议", Layout: "list",
				Bullets: []string{"优先推进 3 个项目", "本周完成方案初稿", "同步审批中心走商机草稿流程"},
			},
		},
		SlideCount: 3,
		Version:    1,
		CreatedBy:  "00000000-0000-0000-0000-000000000002",
		UpdatedBy:  "00000000-0000-0000-0000-000000000002",
		CreatedAt:  now.Add(-time.Hour),
		UpdatedAt:  now.Add(-time.Hour),
	}
	m.decks[deck.ID] = deck
}

func (m *Memory) ListDecks(_ context.Context, orgID string, limit int) ([]domain.Deck, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	decks := make([]domain.Deck, 0)
	for _, deck := range m.decks {
		if deck.OrgID != orgID {
			continue
		}
		item := cloneDeck(deck)
		item.Slides = nil
		decks = append(decks, item)
	}
	sort.Slice(decks, func(i, j int) bool {
		return decks[i].UpdatedAt.After(decks[j].UpdatedAt)
	})
	if limit > 0 && len(decks) > limit {
		decks = decks[:limit]
	}
	return decks, nil
}

func (m *Memory) GetDeck(
	_ context.Context,
	orgID, deckID string,
) (domain.Deck, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	deck, ok := m.decks[deckID]
	if !ok || deck.OrgID != orgID {
		return domain.Deck{}, ErrNotFound
	}
	return cloneDeck(deck), nil
}

func (m *Memory) CreateDeck(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.DeckInput,
) (domain.Deck, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	scope := memoryDeckCreateScope{orgID, actorID, input.CreateKey}
	var requestHash string
	if input.CreateKey != "" {
		var err error
		requestHash, err = deckCreateHash(input)
		if err != nil {
			return domain.Deck{}, err
		}
		if receipt, ok := m.deckCreateReceipts[scope]; ok {
			if receipt.hash != requestHash {
				return domain.Deck{}, ErrIdempotencyConflict
			}
			return cloneDeck(receipt.deck), nil
		}
	}

	now := time.Now().UTC()
	deck := domain.Deck{
		OrgID:      orgID,
		ID:         uuid.NewString(),
		Title:      input.Title,
		Theme:      input.Theme,
		Slides:     cloneDeckSlides(assignDeckSlideIDs(input.Slides)),
		SlideCount: len(input.Slides),
		Version:    1,
		CreatedBy:  actorID,
		UpdatedBy:  actorID,
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	m.decks[deck.ID] = deck
	if input.CreateKey != "" {
		if m.deckCreateReceipts == nil {
			m.deckCreateReceipts = make(map[memoryDeckCreateScope]memoryDeckCreateReceipt)
		}
		m.deckCreateReceipts[scope] = memoryDeckCreateReceipt{hash: requestHash, deck: deck}
	}
	m.addAuditLocked(orgID, actorID, "deck.create", "deck", deck.ID, requestHash, traceID)
	return cloneDeck(deck), nil
}

func (m *Memory) UpdateDeck(
	_ context.Context,
	orgID, deckID, actorID, traceID string,
	input domain.DeckInput,
) (domain.Deck, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	deck, ok := m.decks[deckID]
	if !ok || deck.OrgID != orgID {
		return domain.Deck{}, ErrNotFound
	}
	if input.ExpectedVersion != 0 && input.ExpectedVersion != deck.Version {
		return domain.Deck{}, ErrVersionConflict
	}
	deck.Title = input.Title
	deck.Theme = input.Theme
	deck.Slides = cloneDeckSlides(assignDeckSlideIDs(input.Slides))
	deck.SlideCount = len(input.Slides)
	deck.Version++
	deck.UpdatedBy = actorID
	deck.UpdatedAt = time.Now().UTC()
	m.decks[deckID] = deck
	m.addAuditLocked(orgID, actorID, "deck.update", "deck", deckID, "", traceID)
	return cloneDeck(deck), nil
}

func cloneDeck(deck domain.Deck) domain.Deck {
	cloned := deck
	cloned.Slides = cloneDeckSlides(deck.Slides)
	return cloned
}

func cloneDeckSlides(slides []domain.DeckSlide) []domain.DeckSlide {
	if slides == nil {
		return nil
	}
	cloned := make([]domain.DeckSlide, len(slides))
	for index, slide := range slides {
		cloned[index] = slide
		cloned[index].Bullets = append([]string(nil), slide.Bullets...)
	}
	return cloned
}
