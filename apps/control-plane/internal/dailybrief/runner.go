package dailybrief

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	runnerPath     = "/internal/v1/daily-briefs/run"
	runnerHeader   = "X-Deos-Brief-Token"
	maxResultBytes = 64 << 10
)

type Runner struct {
	client   *http.Client
	endpoint string
	token    string
}

func NewRunner(rawURL, token string) (*Runner, error) {
	if rawURL == "" && token == "" {
		return nil, nil
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") ||
		(parsed.Path != "" && parsed.Path != "/") || parsed.RawQuery != "" || parsed.Fragment != "" ||
		len(token) < 32 || strings.ContainsAny(token, " \t\r\n") {
		return nil, errors.New("daily brief requires a runner origin URL and a token of at least 32 characters")
	}
	parsed.Path = runnerPath
	return &Runner{
		client: &http.Client{
			Timeout:       90 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
		},
		endpoint: parsed.String(),
		token:    token,
	}, nil
}

type runEvent struct {
	Stage    string `json:"stage"`
	Title    string `json:"title"`
	Markdown string `json:"markdown"`
	Error    string `json:"error"`
}

type runnerError struct {
	retryable bool
	message   string
}

func (e *runnerError) Error() string { return e.message }

type runnerBusyError struct {
	delay time.Duration
}

func (e *runnerBusyError) Error() string { return "简报执行节点暂时满载" }

func backpressure(response *http.Response) (time.Duration, bool) {
	if response.StatusCode != http.StatusServiceUnavailable && response.StatusCode != http.StatusTooManyRequests {
		return 0, false
	}
	raw := strings.TrimSpace(response.Header.Get("Retry-After"))
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 0 {
		return 0, false
	}
	return time.Duration(min(max(seconds, 1), 30)) * time.Second, true
}

func (r *Runner) Run(ctx context.Context, runID, topic string, progress func(string) error) (runEvent, error) {
	body, err := json.Marshal(map[string]string{"runId": runID, "topic": topic})
	if err != nil {
		return runEvent{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint, bytes.NewReader(body))
	if err != nil {
		return runEvent{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/x-ndjson")
	req.Header.Set(runnerHeader, r.token)
	resp, err := r.client.Do(req)
	if err != nil {
		return runEvent{}, &runnerError{true, "简报执行节点暂不可用"}
	}
	defer resp.Body.Close()
	if delay, busy := backpressure(resp); busy {
		return runEvent{}, &runnerBusyError{delay}
	}
	if resp.StatusCode != http.StatusOK {
		retryable := resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= http.StatusInternalServerError
		return runEvent{}, &runnerError{retryable, "简报执行节点暂不可用"}
	}
	scanner := bufio.NewScanner(io.LimitReader(resp.Body, 4*maxResultBytes))
	scanner.Buffer(make([]byte, 4096), 2*maxResultBytes+4096)
	for scanner.Scan() {
		var event runEvent
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
			return runEvent{}, &runnerError{false, "简报执行节点返回无效的进度"}
		}
		switch event.Stage {
		case "fetching", "composing":
			if err := progress(event.Stage); err != nil {
				return runEvent{}, fmt.Errorf("save brief progress: %w", err)
			}
		case "done":
			if strings.TrimSpace(event.Title) == "" || len(event.Title) > 512 ||
				strings.ContainsAny(event.Title, "\r\n\x00") ||
				strings.TrimSpace(event.Markdown) == "" || len(event.Markdown) > maxResultBytes ||
				strings.ContainsRune(event.Markdown, '\x00') {
				return runEvent{}, &runnerError{false, "简报结果缺失或超出大小限制"}
			}
			return event, nil
		case "failed":
			message := strings.TrimSpace(event.Error)
			if message == "" || len(message) > 512 || strings.ContainsAny(message, "\r\n\x00") {
				message = "简报执行失败"
			}
			return runEvent{}, &runnerError{false, message}
		default:
			return runEvent{}, &runnerError{false, "简报执行节点返回未知阶段"}
		}
	}
	return runEvent{}, &runnerError{true, "简报执行中断，请稍后重试"}
}
