package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	minimaxH3                = "MiniMax-H3"
	minimaxVideoDownloadHost = "cdn.hailuoai.com"
	video768pUnit            = "video_768p_second"
	video2kUnit              = "video_2k_second"
	videoPollDelay           = 5 * time.Second
	// Base64 plus job metadata must fit the control-plane's 32 MiB JSON limit.
	maxOfficialVideoBytes = 22 << 20
)

type OfficialVideoOptions struct {
	DurationSeconds int    `json:"durationSeconds,omitempty"`
	Resolution      string `json:"resolution,omitempty"`
	AspectRatio     string `json:"aspectRatio,omitempty"`
	GenerateAudio   *bool  `json:"generateAudio,omitempty"`
}

type OfficialVideoMetadata struct {
	DurationSeconds int    `json:"durationSeconds"`
	Resolution      string `json:"resolution"`
	AspectRatio     string `json:"aspectRatio"`
}

var minimaxTaskID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var minimaxVideoTooLarge = invalidNative("upstream video exceeds the gateway result limit")

func minimaxAspectRatio(value string) bool {
	return slices.Contains([]string{"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"}, value)
}

func minimaxVideoOptions(input OfficialInput) (OfficialVideoOptions, bool) {
	var options OfficialVideoOptions
	if input.Video != nil {
		options = *input.Video
	}
	if options.DurationSeconds == 0 {
		options.DurationSeconds = 5
	}
	if options.Resolution == "" {
		options.Resolution = "768P"
	}
	if options.AspectRatio == "" {
		options.AspectRatio = "16:9"
		if len(input.Attachments) == 1 {
			options.AspectRatio = "adaptive"
		}
	}
	prompt := strings.TrimSpace(input.Text)
	if prompt == "" || !utf8.ValidString(prompt) || utf8.RuneCountInString(prompt) > 7000 ||
		options.DurationSeconds < 4 || options.DurationSeconds > 15 ||
		(options.Resolution != "768P" && options.Resolution != "2K") || input.Voice != "" ||
		len(input.Messages) != 0 || len(input.Tools) != 0 || len(input.Functions) != 0 {
		return options, false
	}
	switch len(input.Attachments) {
	case 0:
		return options, minimaxAspectRatio(options.AspectRatio)
	case 1:
		file := input.Attachments[0]
		return options, options.AspectRatio == "adaptive" &&
			slices.Contains([]string{"image/jpeg", "image/png", "image/webp"}, file.MimeType) &&
			http.DetectContentType(file.Data) == file.MimeType
	default:
		return options, false
	}
}

func minimaxSecondUnit(resolution string) string {
	if resolution == "2K" {
		return video2kUnit
	}
	return video768pUnit
}

func minimaxVideoUsage(options OfficialVideoOptions, seconds int) OfficialUsage {
	usage := OfficialUsage{"call": 1, video768pUnit: 0, video2kUnit: 0}
	usage[minimaxSecondUnit(options.Resolution)] = float64(seconds)
	return usage
}

func (n nativeUpstream) createMinimaxVideo(ctx context.Context, model string, input OfficialInput, options OfficialVideoOptions) (string, error) {
	if n.target.Protocol != "minimax" || model != minimaxH3 {
		return "", invalidNative("unsupported MiniMax video model")
	}
	content := []map[string]any{{"type": "text", "text": strings.TrimSpace(input.Text)}}
	if len(input.Attachments) == 1 {
		content = append(content, map[string]any{
			"type": "image_url", "role": "first_frame",
			"image_url": map[string]string{"url": input.Attachments[0].dataURI()},
		})
	}
	payload := struct {
		Model         string           `json:"model"`
		Content       []map[string]any `json:"content"`
		Duration      int              `json:"duration"`
		Resolution    string           `json:"resolution"`
		Ratio         string           `json:"ratio"`
		GenerateAudio *bool            `json:"generate_audio,omitempty"`
	}{
		Model: model, Content: content, Duration: options.DurationSeconds,
		Resolution: options.Resolution, Ratio: options.AspectRatio, GenerateAudio: options.GenerateAudio,
	}
	res, err := n.postJSON(ctx, "/v2/video_generation", payload, false, nil)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var created struct {
		TaskID string `json:"task_id"`
	}
	if err := decodeMinimaxVideoResponse(res.Body, &created); err != nil {
		return "", err
	}
	if !minimaxTaskID.MatchString(created.TaskID) {
		return "", invalidNative("MiniMax omitted a valid video task ID")
	}
	return created.TaskID, nil
}

type minimaxVideoTask struct {
	ID         string `json:"id"`
	Model      string `json:"model"`
	Status     string `json:"status"`
	Resolution string `json:"resolution"`
	Duration   int    `json:"duration"`
	Ratio      string `json:"ratio"`
	Content    struct {
		URL string `json:"url"`
	} `json:"content"`
	Usage struct {
		OutputSeconds *int `json:"output_seconds"`
	} `json:"usage"`
}

func (n nativeUpstream) queryMinimaxVideo(ctx context.Context, taskID string) (minimaxVideoTask, error) {
	var reply struct {
		Task minimaxVideoTask `json:"task"`
	}
	if !minimaxTaskID.MatchString(taskID) {
		return reply.Task, invalidNative("invalid MiniMax video task ID")
	}
	res, err := n.request(ctx, http.MethodGet, "/v2/query/video_generation/"+taskID, nil, "", false, nil)
	if err != nil {
		return reply.Task, err
	}
	defer res.Body.Close()
	if err := decodeMinimaxVideoResponse(res.Body, &reply); err != nil {
		return reply.Task, err
	}
	if reply.Task.ID != taskID || reply.Task.Model != minimaxH3 {
		return reply.Task, invalidNative("MiniMax returned a different video task or model")
	}
	return reply.Task, nil
}

func decodeMinimaxVideoResponse(body io.Reader, result any) error {
	const limit = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		safe := transportError(err)
		safe.Err = nil
		return safe
	}
	if len(raw) > limit || json.Unmarshal(raw, result) != nil {
		return invalidNative("invalid MiniMax video response")
	}
	return nil
}

func (n nativeUpstream) waitMinimaxVideo(ctx context.Context, taskID string,
	fetchResult func(minimaxVideoTask) (MediaOutput, OfficialUsage, error),
) (MediaOutput, OfficialUsage, error) {
	for {
		task, err := n.queryMinimaxVideo(ctx, taskID)
		if err == nil {
			switch task.Status {
			case "succeeded":
				output, usage, resultErr := fetchResult(task)
				if resultErr == nil || !minimaxVideoRetryable(resultErr) {
					return output, usage, resultErr
				}
			case "queued", "running":
			case "failed", "cancelled":
				return MediaOutput{}, nil, invalidNative("MiniMax video generation did not complete")
			default:
				return MediaOutput{}, nil, invalidNative("unknown MiniMax video task status")
			}
		} else if !minimaxVideoRetryable(err) {
			return MediaOutput{}, nil, err
		}
		timer := time.NewTimer(videoPollDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return MediaOutput{}, nil, ctx.Err()
		case <-timer.C:
		}
	}
}

func minimaxVideoRetryable(err error) bool {
	var upstream *UpstreamError
	return errors.As(err, &upstream) && upstream.Retryable
}

func (n nativeUpstream) minimaxVideoResult(ctx context.Context, task minimaxVideoTask, options OfficialVideoOptions) (MediaOutput, OfficialUsage, error) {
	if task.Duration < 4 || task.Duration > options.DurationSeconds || task.Resolution != options.Resolution ||
		task.Usage.OutputSeconds == nil || *task.Usage.OutputSeconds != task.Duration || !minimaxAspectRatio(task.Ratio) ||
		(options.AspectRatio != "adaptive" && task.Ratio != options.AspectRatio) {
		return MediaOutput{}, nil, invalidNative("MiniMax returned invalid video metadata or billable usage")
	}
	data, err := n.downloadMinimaxVideo(ctx, task.Content.URL)
	if err != nil {
		return MediaOutput{}, nil, err
	}
	meta := &OfficialVideoMetadata{DurationSeconds: task.Duration, Resolution: task.Resolution, AspectRatio: task.Ratio}
	return MediaOutput{Data: data, MediaType: "video/mp4", Video: meta},
		minimaxVideoUsage(options, *task.Usage.OutputSeconds), nil
}

func (n nativeUpstream) downloadMinimaxVideo(ctx context.Context, raw string) ([]byte, error) {
	target, err := url.Parse(raw)
	if err != nil || len(raw) > 8192 || target.Scheme != "https" || target.User != nil || target.Fragment != "" ||
		(target.Port() != "" && target.Port() != "443") ||
		!strings.EqualFold(target.Hostname(), minimaxVideoDownloadHost) {
		return nil, invalidNative("MiniMax returned an unsupported video download origin")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, invalidNative("invalid MiniMax video download")
	}
	// The signed CDN URL is a separate request. Never forward the managed API key.
	req.Header.Set("Accept", "video/mp4")
	res, err := n.client.Do(req)
	if err != nil {
		safe := transportError(err)
		safe.Err = nil
		return nil, safe
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, httpError(res.StatusCode, []byte("video download failed"))
	}
	if res.ContentLength > maxOfficialVideoBytes {
		return nil, minimaxVideoTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxOfficialVideoBytes+1))
	if err != nil {
		safe := transportError(err)
		safe.Err = nil
		return nil, safe
	}
	if len(data) > maxOfficialVideoBytes {
		return nil, minimaxVideoTooLarge
	}
	if http.DetectContentType(data) != "video/mp4" {
		return nil, invalidNative("invalid upstream video")
	}
	return data, nil
}
