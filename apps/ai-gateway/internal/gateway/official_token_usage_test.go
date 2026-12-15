package gateway

import (
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func TestNativeChatSettlementRequiresMeasuredTokenUnits(t *testing.T) {
	cases := []struct {
		name, usage string
		valid       bool
		wantTotal   int
	}{
		{name: "total only", usage: `{"total_tokens":8}`},
		{name: "zero total only", usage: `{"total_tokens":0}`},
		{name: "missing input", usage: `{"output_tokens":2,"total_tokens":8}`},
		{name: "missing output without total", usage: `{"input_tokens":6}`},
		{name: "null output", usage: `{"input_tokens":6,"output_tokens":null,"total_tokens":8}`},
		{name: "over authorized amount", usage: `{"input_tokens":6,"output_tokens":100000}`},
		{name: "explicit zero output", usage: `{"input_tokens":6,"output_tokens":0}`, valid: true, wantTotal: 6},
		{name: "both explicit zero with omitted total", usage: `{"input_tokens":0,"output_tokens":0}`, valid: true},
		{name: "both explicit zero with zero total", usage: `{"input_tokens":0,"output_tokens":0,"total_tokens":0}`, valid: true},
	}
	for _, protocol := range []string{"openai", "deepseek", "qwen", "glm"} {
		for _, tc := range cases {
			for _, stream := range []bool{false, true} {
				t.Run(protocol+"/"+tc.name+"/stream="+strconv.FormatBool(stream), func(t *testing.T) {
					store := newOfficialRouteProbeStore(t, protocol, "chat")
					_, target, err := store.Route("probe-route")
					if err != nil {
						t.Fatal(err)
					}
					if err := store.VerifyRoute("probe-route", "chat", target.Version); err != nil {
						t.Fatal(err)
					}
					snapshot := store.Snapshot()
					snapshot.Models[0].Enabled = true
					if _, err := store.Save(snapshot); err != nil {
						t.Fatal(err)
					}
					svc := NewService(config.Config{Currency: "CNY", OfficialModels: store}, nil, nil)
					bills := &officialBillingStub{}
					svc.SetBilling(config.BillingEnforce, bills)
					usage := tc.usage
					svc.officialHTTP.Transport = officialHTTPFunc(func(*http.Request) (*http.Response, error) {
						return tokenUsageResponse(protocol, stream, usage), nil
					})
					principal := Principal{OrgID: "tenant", UserID: "user"}
					req := ChatRequest{Model: "probe-model", Messages: []Message{{Role: "user", Content: "Say OK"}}, MaxTokens: 64}
					invoke := func(id string) (*Meta, *Error) {
						if stream {
							return svc.ChatStream(t.Context(), principal, req, id, func(ChatChunk) error { return nil })
						}
						_, meta, failure := svc.Chat(t.Context(), principal, req, id)
						return meta, failure
					}
					health := func() RouteHealth { return svc.OfficialHealth(store.Snapshot())[0] }
					capacity := health().RemainingCapacity
					const traceID = "request-metered"
					meta, failure := invoke(traceID)
					if !tc.valid {
						if failure == nil || failure.Code != "invalid_upstream_usage" || bills.settlement.RequestID != "" || bills.release.RequestID != traceID {
							t.Fatalf("rejected usage: error=%v settlement=%+v release=%+v", failure, bills.settlement, bills.release)
						}
						if got := health(); !got.RuntimeObserved || got.SuccessRate != 0 || got.FirstTokenObserved ||
							got.LastError != "invalid_upstream_usage" || got.State != "closed" || got.RemainingCapacity != capacity {
							t.Fatalf("rejected usage route health: %+v", got)
						}
						usage = `{"input_tokens":6,"output_tokens":0}`
						if _, failure := invoke("request-metered-followup"); failure != nil {
							t.Fatal(failure)
						}
						if got := health(); got.SuccessRate != .5 || !got.FirstTokenObserved || got.LastError != "" || got.RemainingCapacity != capacity {
							t.Fatalf("route health after valid follow-up: %+v", got)
						}
						return
					}
					input, hasInput := bills.settlement.UsageUnits["input_tokens_1k"]
					output, hasOutput := bills.settlement.UsageUnits["output_tokens_1k"]
					if failure != nil || bills.settlement.RequestID != traceID || !hasInput || !hasOutput ||
						input != float64(tc.wantTotal)/1000 || output != 0 || meta.Usage.TotalTokens != tc.wantTotal {
						t.Fatalf("explicit usage: error=%v settlement=%+v meta=%+v", failure, bills.settlement, meta)
					}
				})
			}
		}
	}
}

func TestGLMFileParsingMetersPagesWithoutFabricatingTokenUnits(t *testing.T) {
	upstream := glmTestUpstream(func(*http.Request) (*http.Response, error) {
		return glmTestResponse(`{"id":"ocr-task","md_results":"Extracted text","data_info":{"num_pages":2},"usage":{"prompt_tokens":10,"total_tokens":30}}`), nil
	})
	input := OfficialInput{Attachments: []OfficialFile{{Name: "scan.pdf", MimeType: "application/pdf", Data: []byte("%PDF-1.4\n")}}}
	_, usage, _, err := upstream.media(t.Context(), "glm-ocr", "file_parse", input)
	_, hasOutput := usage["output_tokens_1k"]
	if err != nil || usage["call"] != 1 || usage["page"] != 2 || usage["input_tokens_1k"] != 0.01 || hasOutput {
		t.Fatalf("usage=%+v err=%v", usage, err)
	}
}

func TestNativeRouteProbeRequiresConfiguredTokenUnits(t *testing.T) {
	for _, tc := range []struct {
		name, retailUnit, costUnit, ordinaryUsage, streamingUsage string
		valid                                                     bool
	}{
		{name: "incomplete ordinary response", retailUnit: "output_tokens_1k", ordinaryUsage: `{"input_tokens":6,"total_tokens":8}`, streamingUsage: `{"input_tokens":6,"output_tokens":2}`},
		{name: "incomplete final stream response", retailUnit: "output_tokens_1k", ordinaryUsage: `{"input_tokens":6,"output_tokens":2}`, streamingUsage: `{"total_tokens":8}`},
		{name: "input-only pricing", retailUnit: "input_tokens_1k", ordinaryUsage: `{"input_tokens":6}`, streamingUsage: `{"input_tokens":6}`, valid: true},
		{name: "call-only pricing", retailUnit: "call", ordinaryUsage: `{"total_tokens":8}`, streamingUsage: `{"total_tokens":8}`, valid: true},
		{name: "call pricing with output token cost", retailUnit: "call", costUnit: "output_tokens_1k", ordinaryUsage: `{"input_tokens":6,"total_tokens":8}`, streamingUsage: `{"total_tokens":8}`},
		{name: "explicit zero is measurable", retailUnit: "output_tokens_1k", ordinaryUsage: `{"input_tokens":0,"output_tokens":0}`, streamingUsage: `{"input_tokens":0,"output_tokens":0}`, valid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const capability = "reasoning"
			store := newOfficialRouteProbeStore(t, "openai", capability)
			snapshot := store.Snapshot()
			snapshot.Models[0].Prices = []config.OfficialPrice{{Capability: capability, Unit: tc.retailUnit, PointsMicros: 1_000_000}}
			if tc.costUnit != "" {
				snapshot.Models[0].Routes[0].Prices = []config.OfficialCost{{Capability: capability, Unit: tc.costUnit, CostMicros: 10, Currency: "CNY"}}
			}
			if _, err := store.Save(snapshot); err != nil {
				t.Fatal(err)
			}
			svc := NewService(config.Config{Currency: "CNY", OfficialModels: store}, nil, nil)
			svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				payload, err := io.ReadAll(req.Body)
				if err != nil {
					t.Fatal(err)
				}
				if strings.Contains(string(payload), `"stream":true`) {
					return tokenUsageResponse("openai", true, tc.streamingUsage), nil
				}
				return tokenUsageResponse("openai", false, tc.ordinaryUsage), nil
			})
			_, failure := svc.TestOfficialRoute(t.Context(), "probe-route", capability)
			snapshot = store.Snapshot()
			snapshot.Models[0].Enabled = true
			_, publishErr := store.Save(snapshot)
			if (failure == nil) != tc.valid || (publishErr == nil) != tc.valid || (failure != nil && failure.Code != "route_test_usage_missing") {
				t.Fatalf("valid=%t probe error=%v publish error=%v", tc.valid, failure, publishErr)
			}
			if tc.valid && tc.retailUnit != "output_tokens_1k" {
				bills := &officialBillingStub{}
				svc.SetBilling(config.BillingEnforce, bills)
				principal := Principal{OrgID: "tenant", UserID: "user"}
				req := ChatRequest{Model: "probe-model", Messages: []Message{{Role: "user", Content: "Say OK"}}, MaxTokens: 64, officialCapability: capability}
				response, _, failure := svc.Chat(t.Context(), principal, req, "priced-requests")
				_, billedOutput := bills.settlement.UsageUnits["output_tokens_1k"]
				if failure != nil || billedOutput || (tc.retailUnit == "input_tokens_1k" && (bills.settlement.ActualMicros != 60 || response.Usage.TotalTokens != 0)) ||
					(tc.retailUnit == "call" && bills.settlement.ActualMicros != 10_000) {
					t.Fatalf("usage=%+v response=%+v error=%v", bills.settlement, response, failure)
				}
			}
		})
	}
}

func tokenUsageResponse(protocol string, stream bool, usage string) *http.Response {
	var response string
	switch protocol {
	case "openai", "deepseek":
		response = `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}],"usage":` + usage + `}`
		if stream {
			response = "data: " + `{"type":"response.output_text.delta","delta":"OK"}` + "\n\n" +
				"data: " + `{"type":"response.completed","response":` + response + "}\n\n"
		}
	case "qwen":
		response = `{"output":{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]},"usage":` + usage + `}`
		if stream {
			response = "data: " + `{"output":{"choices":[{"message":{"content":"OK"}}]},"usage":{"input_tokens":4,"output_tokens":1}}` + "\n\n" +
				"data: " + `{"output":{"choices":[{"message":{"content":""},"finish_reason":"stop"}]},"usage":` + usage + "}\n\n" +
				"data: {\"usage\":{}}\n\n"
		}
	case "glm":
		usage = strings.NewReplacer("input_tokens", "prompt_tokens", "output_tokens", "completion_tokens").Replace(usage)
		response = `{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}],"usage":` + usage + `}`
		if stream {
			response = "data: " + `{"choices":[{"delta":{"content":"OK"}}],"usage":{"prompt_tokens":4,"completion_tokens":1}}` + "\n\n" +
				"data: " + `{"choices":[{"finish_reason":"stop"}]}` + "\n\n" +
				"data: " + `{"choices":[],"usage":` + usage + "}\n\n" +
				"data: {\"usage\":{}}\n\ndata: [DONE]\n\n"
		}
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(response))}
}
