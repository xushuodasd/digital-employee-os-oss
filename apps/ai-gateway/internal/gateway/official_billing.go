package gateway

import (
	"encoding/binary"
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

func effectiveOfficialPrices(model config.OfficialModel, capability string, at time.Time) []billing.CustomerPrice {
	prices := map[string]config.OfficialPrice{}
	for _, candidate := range model.Prices {
		if candidate.Capability != capability || (candidate.EffectiveAt != nil && candidate.EffectiveAt.After(at)) {
			continue
		}
		existing, ok := prices[candidate.Unit]
		if !ok || (candidate.EffectiveAt != nil &&
			(existing.EffectiveAt == nil || candidate.EffectiveAt.After(*existing.EffectiveAt))) {
			prices[candidate.Unit] = candidate
		}
	}
	result := make([]billing.CustomerPrice, 0, len(prices))
	for unit, price := range prices {
		result = append(result, billing.CustomerPrice{Unit: unit, PointsMicros: price.PointsMicros})
	}
	slices.SortFunc(result, func(a, b billing.CustomerPrice) int { return strings.Compare(a.Unit, b.Unit) })
	return result
}

func effectiveOfficialCosts(prices []config.OfficialCost, capability string, at time.Time) []config.OfficialCost {
	active := map[string]config.OfficialCost{}
	for _, price := range prices {
		if price.Capability != capability || (price.EffectiveAt != nil && price.EffectiveAt.After(at)) {
			continue
		}
		previous, exists := active[price.Unit]
		if !exists || (price.EffectiveAt != nil && (previous.EffectiveAt == nil || price.EffectiveAt.After(*previous.EffectiveAt))) {
			active[price.Unit] = price
		}
	}
	out := make([]config.OfficialCost, 0, len(active))
	for _, price := range active {
		out = append(out, price)
	}
	return out
}

func usageMeasurable(prices []billing.CustomerPrice, costs []config.OfficialCost, usage OfficialUsage) bool {
	for _, price := range prices {
		if _, ok := usage[price.Unit]; !ok {
			return false
		}
	}
	for _, cost := range costs {
		if _, ok := usage[cost.Unit]; !ok {
			return false
		}
	}
	return true
}

func pointMicrosToCNYMicros(amount int64) int64 {
	return (amount + 99) / 100
}

func officialRateMicros(prices []billing.CustomerPrice, unit string) int64 {
	for _, price := range prices {
		if price.Unit == unit {
			return pointMicrosToCNYMicros(price.PointsMicros)
		}
	}
	return 0
}

func priceUsage(prices []billing.CustomerPrice, usage OfficialUsage) int64 {
	var points float64
	for _, price := range prices {
		points += float64(price.PointsMicros) * usage[price.Unit]
	}
	return int64(math.Ceil(points))
}

// Official adapters keep the presence of each upstream counter alongside the
// public Usage summary, whose integer fields cannot distinguish zero from omission.
type officialTokenUsage struct {
	input, output, total *int
}

func (u officialTokenUsage) reported() bool {
	return u.input != nil || u.output != nil || u.total != nil
}

func (u officialTokenUsage) summary() Usage {
	var usage Usage
	if u.input != nil {
		usage.PromptTokens = *u.input
	}
	if u.output != nil {
		usage.CompletionTokens = *u.output
	}
	if u.total != nil {
		usage.TotalTokens = *u.total
	}
	if u.input != nil && u.output != nil {
		usage.Normalize()
	}
	return usage
}

func chatUsageUnits(tokens officialTokenUsage) OfficialUsage {
	usage := tokens.summary()
	units := OfficialUsage{}
	if usage.TotalTokens < 0 || usage.PromptTokens < 0 || usage.CompletionTokens < 0 ||
		usage.PromptTokens > 4_000_000 || usage.CompletionTokens > 4_000_000 {
		return units
	}
	if tokens.input != nil {
		units["input_tokens_1k"] = float64(usage.PromptTokens) / 1000
	}
	if tokens.output != nil {
		units["output_tokens_1k"] = float64(usage.CompletionTokens) / 1000
	}
	return units
}

func estimateOfficialChatCost(req *ChatRequest, prices []billing.CustomerPrice) (int64, bool) {
	inputTokens := len(req.Tools) + len(req.Functions) + len(req.ToolChoice)
	for _, message := range req.Messages {
		inputTokens += len(message.Content) + 128
		for _, tool := range message.ToolCalls {
			inputTokens += len(tool.Function.Arguments) + len(tool.Function.Name) + 64
		}
	}
	for _, file := range req.officialFiles {
		// Byte-derived allowance protects the wallet from expensive media input.
		inputTokens += max(4096, len(file.Data)/16)
	}
	if req.officialCapability == "web_search" {
		inputTokens += 16_384
	}
	maxTokens := req.MaxTokens
	if maxTokens <= 0 {
		maxTokens = fallbackReservationCompletionTokens
		req.MaxTokens = maxTokens
	}
	if inputTokens > 4_000_000 || maxTokens > 4_000_000 {
		return 0, false
	}
	usage := chatUsageUnits(officialTokenUsage{input: &inputTokens, output: &maxTokens})
	usage["call"], usage["image"] = 1, float64(len(req.officialFiles))
	if req.officialCapability == "web_search" {
		usage["call"] = maxOfficialSearchCalls
	}
	return pointMicrosToCNYMicros(priceUsage(prices, usage)), true
}

func estimateOfficialMediaUsage(capability string, input OfficialInput) OfficialUsage {
	usage := OfficialUsage{"call": 1}
	switch capability {
	case "file_parse":
		usage["page"] = 200
		if strings.HasPrefix(input.Attachments[0].MimeType, "image/") {
			usage["page"] = 1
		}
		usage["input_tokens_1k"] = float64(len(input.Attachments[0].Data)) / 1000
		usage["output_tokens_1k"] = 16
	case "transcription":
		usage["minute"] = wavSeconds(input.Attachments[0].Data) / 60
	case "image_generation":
		usage["image"] = 1
	case "speech":
		usage["characters_1k"] = float64(utf8.RuneCountInString(input.Text)) / 1000
	}
	return usage
}

func accountOfficialUsage(meta *Meta, route config.OfficialTarget, usage OfficialUsage, hold *billing.Reservation) *UpstreamError {
	if !usageMeasurable(meta.CustomerPrices, route.Prices, usage) {
		return &UpstreamError{Kind: kindInvalidUsage, Status: 502, Message: "upstream omitted a configured billing unit"}
	}
	meta.RouteID = route.ID
	meta.Upstream = route.ChannelID
	meta.UpstreamModel = route.UpstreamModel
	meta.UsageUnits = usage
	meta.CostMicros = pointMicrosToCNYMicros(priceUsage(meta.CustomerPrices, usage))
	var original, normalized float64
	var currency string
	known := true
	for _, price := range route.Prices {
		if price.Capability != meta.Capability {
			continue
		}
		if currency != "" && currency != price.Currency {
			known = false
		}
		currency = price.Currency
		part := float64(price.CostMicros) * usage[price.Unit]
		original += part
		if price.Currency == "CNY" {
			normalized += part
		} else if price.CNYRateMicros > 0 {
			normalized += part * float64(price.CNYRateMicros) / 1_000_000
		} else {
			known = false
		}
	}
	meta.UpstreamCurrency = currency
	meta.UpstreamOriginalCostMicros = int64(math.Ceil(original))
	meta.UpstreamCostKnown = known && currency != ""
	meta.UpstreamCostMicros = int64(math.Ceil(normalized))
	if hold != nil && meta.CostMicros > hold.ReservedMicros {
		return &UpstreamError{Kind: kindInvalidUsage, Status: 502, Message: "upstream usage exceeded the authorized amount"}
	}
	return nil
}

func wavSeconds(data []byte) float64 {
	if len(data) < 44 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return 0
	}
	var byteRate uint32
	var count int
	for offset := 12; offset+8 <= len(data); {
		id := string(data[offset : offset+4])
		size := int(binary.LittleEndian.Uint32(data[offset+4 : offset+8]))
		offset += 8
		if size > len(data)-offset {
			return 0
		}
		switch id {
		case "fmt ":
			if size < 16 || binary.LittleEndian.Uint16(data[offset:offset+2]) != 1 ||
				binary.LittleEndian.Uint16(data[offset+14:offset+16]) != 16 {
				return 0
			}
			channels := binary.LittleEndian.Uint16(data[offset+2 : offset+4])
			sampleRate := binary.LittleEndian.Uint32(data[offset+4 : offset+8])
			if channels == 0 || channels > 2 || sampleRate < 8_000 || sampleRate > 48_000 {
				return 0
			}
			byteRate = uint32(channels) * sampleRate * 2
			if byteRate != binary.LittleEndian.Uint32(data[offset+8:offset+12]) {
				return 0
			}
		case "data":
			count += size
		}
		offset += size + size%2
	}
	if byteRate == 0 {
		return 0
	}
	return float64(count) / float64(byteRate)
}

// CustomerMeta retains attribution, usage, and retail cost for API clients.
func (m *Meta) CustomerMeta() *Meta {
	if m == nil || m.Capability == "" {
		return m
	}
	safe := *m
	safe.Upstream, safe.UpstreamModel, safe.UpstreamRequestID = "", "", ""
	safe.UpstreamCostMicros, safe.UpstreamOriginalCostMicros, safe.UpstreamCurrency = 0, 0, ""
	safe.MarginMicros, safe.MarginPercent, safe.RouteID, safe.PricingRevision = 0, 0, "", 0
	safe.CustomerPrices = nil
	safe.PointsMicros = m.CostMicros * 100
	return &safe
}
