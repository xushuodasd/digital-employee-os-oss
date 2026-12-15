package employee

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/domain"
)

const workerPath = "/internal/v1/qiyao/run"
const workerTokenHeader = "X-Deos-Worker-Token"

type RemoteWorker struct {
	endpoint string
	secret   string
	client   *http.Client
}

type workerRequest struct {
	Model        string `json:"model"`
	SystemPrompt string `json:"systemPrompt"`
	Input        string `json:"input"`
	TraceID      string `json:"traceId"`
}

func NewRemoteWorker(endpoint, secret string) (*RemoteWorker, error) {
	if endpoint == "" && secret == "" {
		return nil, nil
	}
	host, err := url.Parse(endpoint)
	if err != nil || host.Hostname() == "" || (host.Scheme != "http" && host.Scheme != "https") ||
		host.User != nil || host.RawQuery != "" || host.Fragment != "" || strings.Trim(host.Path, "/") != "" ||
		!validWorkerToken(secret) {
		return nil, errors.New("QIYAO_WORKER_URL and QIYAO_WORKER_TOKEN must specify an internal worker and a strong token")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &RemoteWorker{
		endpoint: host.ResolveReference(&url.URL{Path: workerPath}).String(),
		secret:   secret,
		client: &http.Client{
			Transport: transport,
			Timeout:   130 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func (w *RemoteWorker) Run(ctx context.Context, token string, input ExecutionInput) domain.EmployeeRunResult {
	unavailable := domain.EmployeeRunResult{
		Status: domain.RunFailed, ErrorMessage: "云任务执行服务暂时不可用", TraceID: input.TraceID,
		Steps: []domain.EmployeeRunStep{},
	}
	payload, err := json.Marshal(workerRequest{
		Model: input.Model, SystemPrompt: input.SystemPrompt, Input: input.Input, TraceID: input.TraceID,
	})
	if err != nil {
		return unavailable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.endpoint, bytes.NewReader(payload))
	if err != nil {
		return unavailable
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set(workerTokenHeader, w.secret)
	resp, err := w.client.Do(req)
	if err != nil {
		return unavailable
	}
	defer resp.Body.Close()
	var result domain.EmployeeRunResult
	if resp.StatusCode != http.StatusOK ||
		json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&result) != nil ||
		(result.Status != domain.RunSucceeded && result.Status != domain.RunFailed) {
		return unavailable
	}
	return result
}

func validWorkerToken(secret string) bool {
	return len(secret) >= 32 && len(secret) <= 256 &&
		strings.IndexFunc(secret, func(r rune) bool { return r <= ' ' || r >= 127 }) == -1
}

// NewWorkerHandler handles text tasks on a private service network. Model authorization
// and billing remain at the gateway, which receives the task's short-lived JWT.
func NewWorkerHandler(gatewayURL, secret string) (http.Handler, error) {
	if gatewayURL == "" || !validWorkerToken(secret) {
		return nil, errors.New("AI_GATEWAY_URL and QIYAO_WORKER_TOKEN are required")
	}
	key := sha256.Sum256([]byte(secret))
	executor := NewExecutor(gatewayURL, nil)
	executor.client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	available := make(chan struct{}, 16)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST "+workerPath, func(w http.ResponseWriter, r *http.Request) {
		provided := sha256.Sum256([]byte(r.Header.Get(workerTokenHeader)))
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare(key[:], provided[:]) != 1 || !ok || token == "" || len(token) > 16384 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		select {
		case available <- struct{}{}:
			defer func() { <-available }()
		default:
			http.Error(w, "worker busy", http.StatusServiceUnavailable)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 48<<10)
		var req workerRequest
		decoder := json.NewDecoder(r.Body)
		decoder.DisallowUnknownFields()
		if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF ||
			req.Model == "" || len(req.Model) > 160 || len(req.SystemPrompt) > 1024 ||
			len(req.TraceID) > 160 || strings.TrimSpace(req.Input) == "" || utf8.RuneCountInString(req.Input) > 4000 {
			http.Error(w, "invalid task", http.StatusBadRequest)
			return
		}
		result := executor.Run(r.Context(), token, ExecutionInput{
			Input: req.Input, Model: req.Model, TraceID: req.TraceID, SystemPrompt: req.SystemPrompt,
		})
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(result)
	})
	return mux, nil
}
