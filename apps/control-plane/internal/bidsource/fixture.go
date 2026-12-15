package bidsource

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

//go:embed fixture.json
var fixtureData []byte

type Fixture struct{}

func (Fixture) Name() string { return "fixture" }

func (Fixture) Fetch(context.Context) ([]domain.BidNotice, error) {
	var notices []domain.BidNotice
	if err := json.Unmarshal(fixtureData, &notices); err != nil {
		return nil, fmt.Errorf("decode fixture: %w", err)
	}
	now := time.Now().UTC()
	for index := range notices {
		if notices[index].Source == "" {
			notices[index].Source = "fixture"
		}
		if notices[index].ID == "" {
			notices[index].ID = notices[index].Source + ":" + notices[index].ExternalID
		}
		if notices[index].PublishedAt.IsZero() {
			notices[index].PublishedAt = now
		}
		notices[index].FetchedAt = now
	}
	return notices, nil
}
