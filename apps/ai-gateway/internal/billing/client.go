// Package billing is the gateway's client for control-plane ledger calls.
// The gateway never touches billing tables directly; it only reserves,
// settles, or releases against a trace ID.
package billing

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/deos/ai-gateway/internal/config"
)

var (
	ErrInsufficientBalance = errors.New("insufficient balance")
	ErrBudgetExceeded      = errors.New("budget exceeded")
	ErrPilotRequired       = errors.New("pilot activation required")
	ErrPilotExpired        = errors.New("pilot expired")
)

type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string {
	if e.Code == "" {
		return fmt.Sprintf("billing API status %d: %s", e.Status, e.Message)
	}
	return fmt.Sprintf("billing API %s (%d): %s", e.Code, e.Status, e.Message)
}

type Client struct {
	baseURL string
	token   string
	cfg     config.Billing
	http    *http.Client
}

func NewClient(cfg config.Billing) *Client {
	return &Client{
		baseURL: strings.TrimRight(cfg.ControlPlaneURL, "/"),
		token:   cfg.InternalToken,
		cfg:     cfg,
		http:    &http.Client{},
	}
}

type ReserveRequest struct {
	OrgID        string `json:"orgId"`
	UserID       string `json:"userId,omitempty"`
	RequestID    string `json:"requestId"`
	Model        string `json:"model"`
	AppID        string `json:"appId,omitempty"`
	AgentID      string `json:"agentId,omitempty"`
	RunID        string `json:"runId,omitempty"`
	Currency     string `json:"currency,omitempty"`
	AmountMicros int64  `json:"amountMicros"`
}

type Reservation struct {
	ID             string `json:"id"`
	OrgID          string `json:"orgId"`
	RequestID      string `json:"requestId"`
	Model          string `json:"model"`
	Currency       string `json:"currency"`
	ReservedMicros int64  `json:"reservedMicros"`
	SettledMicros  int64  `json:"settledMicros"`
	Status         string `json:"status"`
	Replayed       bool   `json:"replayed,omitempty"`
}

type SettleRequest struct {
	OrgID                      string             `json:"orgId"`
	RequestID                  string             `json:"requestId"`
	ActualMicros               int64              `json:"actualMicros"`
	PromptTokens               int                `json:"promptTokens"`
	CompletionTokens           int                `json:"completionTokens"`
	Upstream                   string             `json:"upstream,omitempty"`
	UpstreamModel              string             `json:"upstreamModel,omitempty"`
	UpstreamRequestID          string             `json:"upstreamRequestId,omitempty"`
	UpstreamCostMicros         int64              `json:"upstreamCostMicros,omitempty"`
	UpstreamCostKnown          bool               `json:"upstreamCostKnown,omitempty"`
	Capability                 string             `json:"capability,omitempty"`
	RouteID                    string             `json:"routeId,omitempty"`
	PricingRevision            int64              `json:"pricingRevision,omitempty"`
	UsageUnits                 map[string]float64 `json:"usageUnits,omitempty"`
	CustomerPrices             []CustomerPrice    `json:"customerPrices,omitempty"`
	UpstreamCurrency           string             `json:"upstreamCurrency,omitempty"`
	UpstreamOriginalCostMicros int64              `json:"upstreamOriginalCostMicros,omitempty"`
}

type CustomerPrice struct {
	Unit         string `json:"unit"`
	PointsMicros int64  `json:"pointsMicros"`
}

type ReleaseRequest struct {
	OrgID     string `json:"orgId"`
	RequestID string `json:"requestId"`
}

func (c *Client) Reserve(ctx context.Context, req ReserveRequest) (Reservation, error) {
	var reservation Reservation
	if err := c.post(ctx, "/internal/v1/billing/reserve", req, &reservation); err != nil {
		return Reservation{}, err
	}
	return reservation, nil
}

func (c *Client) Settle(ctx context.Context, req SettleRequest) error {
	return c.post(ctx, "/internal/v1/billing/settle", req, nil)
}

func (c *Client) Release(ctx context.Context, req ReleaseRequest) error {
	return c.post(ctx, "/internal/v1/billing/release", req, nil)
}

func (c *Client) post(ctx context.Context, path string, payload any, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode billing request: %w", err)
	}
	callCtx, cancel := context.WithTimeout(ctx, c.cfg.Timeout())
	defer cancel()

	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, c.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build billing request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("X-Internal-Token", c.token)

	resp, err := c.http.Do(httpReq)
	if err != nil {
		return fmt.Errorf("call billing API: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if out == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			return nil
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out); err != nil {
			return fmt.Errorf("decode billing response: %w", err)
		}
		return nil
	}

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	var envelope struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &envelope)
	apiErr := &APIError{Status: resp.StatusCode, Code: envelope.Code, Message: envelope.Message}
	if resp.StatusCode == http.StatusForbidden {
		switch envelope.Code {
		case "PILOT_REQUIRED":
			return fmt.Errorf("%w: %s", ErrPilotRequired, apiErr.Error())
		case "PILOT_EXPIRED":
			return fmt.Errorf("%w: %s", ErrPilotExpired, apiErr.Error())
		}
	}
	if resp.StatusCode == http.StatusPaymentRequired {
		if envelope.Code == "BUDGET_EXCEEDED" {
			return fmt.Errorf("%w: %s", ErrBudgetExceeded, apiErr.Error())
		}
		return fmt.Errorf("%w: %s", ErrInsufficientBalance, apiErr.Error())
	}
	return apiErr
}
