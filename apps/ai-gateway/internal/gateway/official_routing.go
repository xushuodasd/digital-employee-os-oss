package gateway

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

type RouteHealth struct {
	RouteID              string   `json:"routeId"`
	State                string   `json:"state"`
	SuccessRate          float64  `json:"successRate"`
	RemainingCapacity    int      `json:"remainingCapacity"`
	FirstTokenMS         int64    `json:"firstTokenMs"`
	RuntimeObserved      bool     `json:"runtimeObserved,omitempty"`
	FirstTokenObserved   bool     `json:"firstTokenObserved,omitempty"`
	LastError            string   `json:"lastError,omitempty"`
	VerifiedCapabilities []string `json:"verifiedCapabilities,omitempty"`
}

type routeStats struct {
	calls       int
	successes   int
	inFlight    int
	successRate float64
	firstToken  time.Duration
	lastError   string
}

type circuit struct {
	failures  int
	openUntil time.Time
	probing   bool
}

// upstreamKey identifies a registered upstream source. It is a struct rather
// than a joined string so distinct (channel, source) pairs cannot collide.
type upstreamKey struct {
	channelID string
	sourceID  string
}

type officialRouting struct {
	mu     sync.Mutex
	routes map[string]*routeStats
	groups map[string]*circuit
	// Count slots independently of target versions so credential rotation preserves capacity.
	upstreams map[upstreamKey]int
	now       func() time.Time
}

func newOfficialRouting() *officialRouting {
	return &officialRouting{
		routes:    make(map[string]*routeStats),
		groups:    make(map[string]*circuit),
		upstreams: make(map[upstreamKey]int),
		now:       time.Now,
	}
}

func (r *officialRouting) order(targets []config.OfficialTarget, capability string) []config.OfficialTarget {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	r.prune(now)
	candidates := make([]config.OfficialTarget, 0, len(targets))
	for _, target := range targets {
		if !slices.Contains(target.Verified, capability) || !r.callable(target, now) {
			continue
		}
		target.Prices = effectiveOfficialCosts(target.Prices, capability, now)
		candidates = append(candidates, target)
	}
	slices.SortStableFunc(candidates, func(a, b config.OfficialTarget) int {
		left, right := r.stats(a), r.stats(b)
		// Round into stable 5-percentage-point buckets so small samples and
		// latency noise cannot continuously reshuffle interchangeable routes.
		if delta := int(right.successRate*20+.01) - int(left.successRate*20+.01); delta != 0 {
			return delta
		}
		if delta := r.remainingCapacity(b) - r.remainingCapacity(a); delta != 0 {
			return delta
		}
		if delta := latencyRank(left.firstToken) - latencyRank(right.firstToken); delta != 0 {
			return delta
		}
		leftCost, rightCost := routeCostRank(a, capability), routeCostRank(b, capability)
		if leftCost < rightCost {
			return -1
		}
		if leftCost > rightCost {
			return 1
		}
		return strings.Compare(a.ID, b.ID)
	})
	return candidates
}

func routeCostRank(target config.OfficialTarget, capability string) float64 {
	cost := 0.0
	found := false
	for _, price := range target.Prices {
		if price.Capability != capability {
			continue
		}
		if price.Currency == "CNY" {
			cost += float64(price.CostMicros)
		} else if price.CNYRateMicros > 0 {
			cost += float64(price.CostMicros) * float64(price.CNYRateMicros) / 1_000_000
		} else {
			return 1e18
		}
		found = true
	}
	if !found {
		return 1e18
	}
	return cost
}

func latencyRank(latency time.Duration) int {
	if latency <= 0 {
		return 20
	}
	return int(latency / (50 * time.Millisecond))
}

func routeLimit(target config.OfficialTarget) int {
	if target.MaxInFlight <= 0 {
		return config.DefaultOfficialMaxInFlight
	}
	return target.MaxInFlight
}

// upstreamOf identifies the capacity pool for linked and matching inline routes.
func upstreamOf(target config.OfficialTarget) (upstreamKey, bool) {
	if target.UpstreamCapacitySourceID == "" {
		return upstreamKey{}, false
	}
	return upstreamKey{channelID: target.ChannelID, sourceID: target.UpstreamCapacitySourceID}, true
}

func upstreamLimit(target config.OfficialTarget) int {
	if target.UpstreamMaxInFlight <= 0 {
		return config.DefaultOfficialMaxInFlight
	}
	return target.UpstreamMaxInFlight
}

// remainingCapacity returns the authoritative free capacity for a target.
// Routes without a registered source use their per-route limit. Callers must hold r.mu.
func (r *officialRouting) remainingCapacity(target config.OfficialTarget) int {
	if key, ok := upstreamOf(target); ok {
		return upstreamLimit(target) - r.upstreams[key]
	}
	return routeLimit(target) - r.stats(target).inFlight
}

func (r *officialRouting) stats(target config.OfficialTarget) *routeStats {
	key := target.ID + ":" + target.Version
	if r.routes[key] == nil {
		r.routes[key] = &routeStats{successRate: 1}
	}
	return r.routes[key]
}

func routeGroups(target config.OfficialTarget) [2]string {
	return [2]string{"address:" + target.ChannelID + ":" + target.URL, "credential:" + target.CredentialVersion}
}

func (r *officialRouting) callable(target config.OfficialTarget, now time.Time) bool {
	if r.remainingCapacity(target) <= 0 {
		return false
	}
	for _, key := range routeGroups(target) {
		group := r.groups[key]
		if group != nil && (now.Before(group.openUntil) || group.probing) {
			return false
		}
	}
	return true
}

func (r *officialRouting) prune(now time.Time) {
	// Configurations are replaceable, so periodically drop cold health objects.
	// Active route states and probes survive pruning.
	if len(r.routes) > 8192 {
		for key, stat := range r.routes {
			if stat.inFlight == 0 {
				delete(r.routes, key)
			}
		}
	}
	if len(r.groups) > 4096 {
		for key, circuit := range r.groups {
			if !circuit.probing && circuit.openUntil.Before(now) {
				delete(r.groups, key)
			}
		}
	}
}

func (r *officialRouting) acquire(target config.OfficialTarget) (func(time.Duration, error), bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	if !r.callable(target, now) {
		return nil, false
	}
	groups := routeGroups(target)
	var probes [2]bool
	for index, key := range groups {
		if circuit := r.groups[key]; circuit != nil && !circuit.openUntil.IsZero() {
			circuit.probing = true
			probes[index] = true
		}
	}
	stats := r.stats(target)
	stats.inFlight++
	upstream, shared := upstreamOf(target)
	if shared {
		r.upstreams[upstream]++
	}
	return func(latency time.Duration, err error) {
		r.mu.Lock()
		defer r.mu.Unlock()
		stats.inFlight--
		if shared {
			r.releaseUpstream(upstream)
		}
		r.record(stats, groups, probes, latency, err)
	}, true
}

func (r *officialRouting) firstAvailable(targets []config.OfficialTarget) (int, func(time.Duration, error)) {
	for i, target := range targets {
		if observe, ok := r.acquire(target); ok {
			return i, observe
		}
	}
	return 0, nil
}

// acquireProbe reserves shared capacity for a probe. It ignores circuits and
// leaves route performance stats untouched. Legacy routes without a registered
// source share no capacity, so they are always allowed to probe.
func (r *officialRouting) acquireProbe(target config.OfficialTarget) (func(), bool) {
	upstream, shared := upstreamOf(target)
	if !shared {
		return nil, true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.remainingCapacity(target) <= 0 {
		return nil, false
	}
	r.upstreams[upstream]++
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.releaseUpstream(upstream)
	}, true
}

// releaseUpstream frees one slot and drops empty entries. Callers must hold r.mu.
func (r *officialRouting) releaseUpstream(key upstreamKey) {
	if r.upstreams[key] > 1 {
		r.upstreams[key]--
		return
	}
	delete(r.upstreams, key)
}

func (r *officialRouting) record(stats *routeStats, groups [2]string, probes [2]bool, latency time.Duration, err error) {
	var upstream *UpstreamError
	report := !errors.Is(err, context.Canceled) && (!errors.As(err, &upstream) || upstream.Kind != kindCanceled)
	transportOK := err == nil
	scope, threshold, cooldown := -1, 0, 30*time.Second
	if report {
		stats.calls++
		outcome := 0.0
		if err == nil {
			outcome = 1
			stats.successes++
			stats.lastError = ""
			// A coarse clock can measure a fast in-process response as exactly
			// zero, which is also the "not observed yet" sentinel.
			if latency <= 0 {
				latency = time.Nanosecond
			}
			if stats.firstToken == 0 {
				stats.firstToken = latency
			} else {
				stats.firstToken = (4*stats.firstToken + latency) / 5
			}
		} else if upstream != nil {
			stats.lastError = upstream.Kind
			switch upstream.Kind {
			case kindAuth:
				scope, threshold, cooldown = 1, 1, time.Minute
			case kindRateLimit:
				scope, threshold, cooldown = 1, 1, 15*time.Second
			case kindNetwork, kindTimeout, kindServer:
				scope, threshold = 0, 3
			case kindInvalidUsage:
				// An unbillable response still confirms address and credential recovery.
				transportOK = true
			}
		}
		stats.successRate = .8*stats.successRate + .2*outcome
	}
	for index, key := range groups {
		c := r.groups[key]
		if index == scope {
			if c == nil {
				c = &circuit{}
				r.groups[key] = c
			}
			c.failures++
			if probes[index] || c.failures >= threshold {
				c.openUntil = r.now().Add(cooldown)
			}
		} else if c != nil && transportOK && (probes[index] || c.openUntil.IsZero()) {
			*c = circuit{}
		}
		if c != nil && probes[index] {
			c.probing = false
		}
	}
}

func (r *officialRouting) health(store *config.OfficialStore, snapshot config.OfficialSnapshot) []RouteHealth {
	health := make([]RouteHealth, 0)
	for _, model := range snapshot.Models {
		for _, route := range model.Routes {
			item := RouteHealth{RouteID: route.ID, State: "untested"}
			_, target, err := store.Route(route.ID)
			if err != nil {
				health = append(health, item)
				continue
			}
			item.VerifiedCapabilities = target.Verified
			if !model.Enabled || route.Disabled || len(target.Verified) == 0 {
				health = append(health, item)
				continue
			}
			r.mu.Lock()
			stats := r.stats(target)
			if stats.calls > 0 {
				item.RuntimeObserved = true
				item.SuccessRate = float64(stats.successes) / float64(stats.calls)
				item.LastError = stats.lastError
			}
			if stats.firstToken > 0 {
				item.FirstTokenObserved = true
				item.FirstTokenMS = stats.firstToken.Milliseconds()
			}
			item.State = "closed"
			item.RemainingCapacity = max(0, r.remainingCapacity(target))
			for _, key := range routeGroups(target) {
				state := r.groups[key]
				if state == nil || state.openUntil.IsZero() {
					continue
				}
				item.RemainingCapacity = 0
				item.State = "half_open"
				if r.now().Before(state.openUntil) {
					item.State = "open"
					break
				}
			}
			r.mu.Unlock()
			health = append(health, item)
		}
	}
	return health
}
