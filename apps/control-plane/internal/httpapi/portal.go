package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxPortalCatalogBytes = 256 << 10

var portalGatewayClient = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.MaxConnsPerHost = 16
	return &http.Client{
		Transport: transport,
		Timeout:   1500 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}()

type portalModel struct {
	ID                string `json:"id"`
	DisplayName       string `json:"displayName"`
	Currency          string `json:"currency"`
	InputMicrosPer1K  *int64 `json:"inputMicrosPer1K"`
	OutputMicrosPer1K *int64 `json:"outputMicrosPer1K"`
}

func WithPortalDownloadURL(downloadURL string) Option {
	return func(h *Handlers) { h.portalDownloadURL = downloadURL }
}

func (m *authHandlers) publicPortal(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	models := m.fetchPortalModels(r.Context())
	available := models != nil
	if !available {
		models = []portalModel{}
	}
	writeJSON(w, http.StatusOK, struct {
		Models             []portalModel `json:"models"`
		ModelsAvailable    bool          `json:"modelsAvailable"`
		DesktopDownloadURL string        `json:"desktopDownloadUrl,omitempty"`
	}{Models: models, ModelsAvailable: available, DesktopDownloadURL: m.portalDownloadURL})
}

// fetchPortalModels returns nil when the authenticated catalog is unavailable.
func (m *authHandlers) fetchPortalModels(ctx context.Context) []portalModel {
	if m.internalToken == "" || m.aiGatewayURL == "" {
		return nil
	}
	gatewayURL, err := url.Parse(m.aiGatewayURL)
	if err != nil || (gatewayURL.Scheme != "http" && gatewayURL.Scheme != "https") ||
		gatewayURL.Hostname() == "" || gatewayURL.User != nil || gatewayURL.RawQuery != "" || gatewayURL.Fragment != "" {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, gatewayURL.JoinPath("internal/v1/catalog/models").String(), nil)
	if err != nil {
		return nil
	}
	req.Header.Set("X-Internal-Token", m.internalToken)
	resp, err := portalGatewayClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxPortalCatalogBytes+1))
	if err != nil || len(body) > maxPortalCatalogBytes {
		return nil
	}
	var catalog struct {
		Models []portalModel `json:"models"`
	}
	if err := json.Unmarshal(body, &catalog); err != nil {
		return nil
	}
	for _, model := range catalog.Models {
		if strings.TrimSpace(model.ID) == "" || strings.TrimSpace(model.DisplayName) == "" || strings.TrimSpace(model.Currency) == "" ||
			model.InputMicrosPer1K == nil || model.OutputMicrosPer1K == nil || *model.InputMicrosPer1K < 0 || *model.OutputMicrosPer1K < 0 {
			return nil
		}
	}
	return catalog.Models
}
