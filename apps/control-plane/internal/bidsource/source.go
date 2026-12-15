package bidsource

import (
	"context"

	"github.com/deos/control-plane/internal/domain"
)

// Source 是标讯采集适配器。
type Source interface {
	Name() string
	Fetch(ctx context.Context) ([]domain.BidNotice, error)
}

var (
	_ Source = (*CCGP)(nil)
	_ Source = Fixture{}
)
