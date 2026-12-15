package config

import (
	"maps"
	"slices"
	"time"
)

type chatPriceKey struct {
	unit      string
	startTime string
}

func chatPrices(prices []OfficialPrice) map[chatPriceKey]int64 {
	rates := make(map[chatPriceKey]int64)
	for _, price := range prices {
		if price.Capability != "chat" {
			continue
		}
		key := chatPriceKey{unit: price.Unit}
		if price.EffectiveAt != nil {
			key.startTime = price.EffectiveAt.UTC().Format(time.RFC3339Nano)
		}
		rates[key] = price.PointsMicros
	}
	return rates
}

// Older gateways could save incomplete chat pricing. Preserve unchanged
// entries when updating other configuration while the gateway withholds chat.
func (m OfficialModel) preservesLegacyChatPrices(current []OfficialModel) bool {
	index := slices.IndexFunc(current, func(model OfficialModel) bool { return model.ID == m.ID })
	if index < 0 {
		return false
	}
	previous := current[index]
	return previous.Enabled && slices.Contains(previous.Capabilities, "chat") &&
		maps.Equal(chatPrices(previous.Prices), chatPrices(m.Prices))
}

type chatPriceSchedule struct {
	input, output, call *time.Time
}

func (m OfficialModel) chatPriceSchedule() chatPriceSchedule {
	var schedule chatPriceSchedule
	for _, price := range m.Prices {
		if price.Capability != "chat" {
			continue
		}
		switch price.Unit {
		case "input_tokens_1k":
			schedule.input = firstPriceStart(schedule.input, price.EffectiveAt)
		case "output_tokens_1k":
			schedule.output = firstPriceStart(schedule.output, price.EffectiveAt)
		case "call":
			schedule.call = firstPriceStart(schedule.call, price.EffectiveAt)
		}
	}
	return schedule
}

func firstPriceStart(previous, next *time.Time) *time.Time {
	if next == nil {
		next = &time.Time{}
	}
	if previous == nil || next.Before(*previous) {
		return next
	}
	return previous
}

func (s chatPriceSchedule) completeAt(at time.Time) bool {
	input := s.input != nil && !s.input.After(at)
	output := s.output != nil && !s.output.After(at)
	call := s.call != nil && !s.call.After(at)
	return input && output || !input && !output && call
}

func (s chatPriceSchedule) continuousFrom(at time.Time) bool {
	if !s.completeAt(at) {
		return false
	}
	// Scheduled prices override an existing price for the same unit. Once a
	// unit takes effect it remains priced, so only the first starts matter.
	if s.input == nil || s.output == nil {
		return s.input == nil && s.output == nil
	}
	return !s.input.After(at) && !s.output.After(at) || s.input.Equal(*s.output)
}

// HasCompleteChatPricing checks the active rate units, including explicit zero
// prices and compatible flat per-call tariffs.
func (m OfficialModel) HasCompleteChatPricing(at time.Time) bool {
	return m.chatPriceSchedule().completeAt(at)
}
