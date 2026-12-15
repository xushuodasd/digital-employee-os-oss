package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

const maxDiscoveredModels = 512
const discoveryPageSize = 50
const maxDiscoveryBytes = 2 << 20

var qwenWorkspaceHost = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*\.(cn-beijing|ap-southeast-1|cn-hongkong|ap-northeast-1|eu-central-1)\.maas\.aliyuncs\.com$`)
var errDiscoveryResponse = newError(http.StatusBadGateway, "model_discovery_failed", "could not retrieve the provider model catalog")

// DiscoverOfficialModels lists catalog metadata without publishing a model or invoking inference.
func (s *Service) DiscoverOfficialModels(ctx context.Context, credentialID string) ([]string, *Error) {
	if s.cfg.OfficialModels == nil {
		return nil, newError(503, "official_models_unavailable", "model configuration is unavailable")
	}
	provider, err := s.cfg.OfficialModels.CredentialProvider(credentialID)
	if err != nil {
		return nil, newError(409, "model_credential_unavailable", "credential is unavailable")
	}

	var path string
	switch provider.Protocol {
	case "openai_compatible":
		path = compatibleResource(provider.URL, "/models")
	case "openai":
		path = "/v1/models"
	case "deepseek":
		path = "/models"
	case "qwen":
		origin, err := url.Parse(provider.URL)
		if err == nil && (origin.Host == "dashscope-us.aliyuncs.com" || qwenWorkspaceHost.MatchString(origin.Host)) &&
			(origin.Path == "" || strings.TrimRight(origin.Path, "/") == "/api/v1") {
			path = "/api/v1/models"
		}
	}
	if path == "" {
		return nil, newError(422, "model_discovery_unsupported", "model discovery is unsupported for this channel")
	}
	endpoint, err := nativeURL(provider.URL, path)
	if err != nil {
		return nil, newError(422, "model_discovery_unsupported", "unsupported model catalog origin")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	ids := make(map[string]struct{})
	addID := func(id string) {
		if config.ValidUpstreamModelID(id) && id != provider.APIKey {
			ids[id] = struct{}{}
		}
	}
	remainingBytes := maxDiscoveryBytes
	for page := 1; page <= (maxDiscoveredModels+discoveryPageSize-1)/discoveryPageSize; page++ {
		pageURL := endpoint
		if provider.Protocol == "qwen" {
			query := url.Values{"page_no": {strconv.Itoa(page)}, "page_size": {strconv.Itoa(discoveryPageSize)}}
			pageURL += "?" + query.Encode()
		}
		response, failure := s.fetchModelPage(ctx, provider, pageURL, &remainingBytes)
		if failure != nil {
			return nil, failure
		}
		if provider.Protocol != "qwen" {
			if response.Data == nil {
				return nil, errDiscoveryResponse
			}
			for _, row := range response.Data {
				addID(row.ID)
			}
			break
		}
		result := response.Output
		if response.Success == nil || !*response.Success || result == nil || result.Total == nil || *result.Total < 0 || result.Models == nil {
			return nil, errDiscoveryResponse
		}
		if len(result.Models) > discoveryPageSize || (len(result.Models) == 0 && (page-1)*discoveryPageSize < *result.Total) {
			return nil, errDiscoveryResponse
		}
		for _, row := range result.Models {
			addID(row.Model)
		}
		if page*discoveryPageSize >= *result.Total {
			break
		}
	}
	models := make([]string, 0, len(ids))
	for id := range ids {
		models = append(models, id)
	}
	slices.Sort(models)
	return models[:min(len(models), maxDiscoveredModels)], nil
}

type discoveryResponse struct {
	Data []struct {
		ID string `json:"id"`
	} `json:"data"`
	Success *bool `json:"success"`
	Output  *struct {
		Total  *int `json:"total"`
		Models []struct {
			Model string `json:"model"`
		} `json:"models"`
	} `json:"output"`
}

func (s *Service) fetchModelPage(ctx context.Context, provider config.OfficialProvider, endpoint string, remaining *int) (discoveryResponse, *Error) {
	var page discoveryResponse
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return page, errDiscoveryResponse
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+provider.APIKey)
	res, err := s.officialHTTP.Do(req)
	if err != nil {
		return page, discoveryFailure(transportError(err).Kind)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return page, discoveryFailure(httpError(res.StatusCode, nil).Kind)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, int64(*remaining)+1))
	if err != nil {
		return page, discoveryFailure(transportError(err).Kind)
	}
	if len(body) > *remaining {
		return page, errDiscoveryResponse
	}
	*remaining -= len(body)
	if err := json.Unmarshal(body, &page); err != nil {
		return page, errDiscoveryResponse
	}
	return page, nil
}

func discoveryFailure(kind string) *Error {
	switch kind {
	case kindAuth:
		return newError(http.StatusBadGateway, "model_discovery_auth", "the provider rejected catalog authentication")
	case kindRateLimit:
		return newError(http.StatusBadGateway, "model_discovery_rate_limited", "the provider rate limited catalog discovery")
	case kindTimeout:
		return newError(http.StatusBadGateway, "model_discovery_timeout", "the provider catalog request timed out")
	default:
		return errDiscoveryResponse
	}
}
