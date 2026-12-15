package gateway

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

const qwenPDFMaxPages = 256

// Keep the inline WAV within the desktop's 12 MiB media and 18 MiB JSON limits.
const maxQwenSpeechBytes = 12 << 20

func qwenMediaModelSupported(model, capability string) bool {
	switch capability {
	case "transcription":
		return model == "qwen-audio-3.0-asr-flash"
	case "file_parse":
		return slices.Contains([]string{"qwen4-max", "qwen3.8-max", "qwen3.8-max-0902",
			"qwen3.8-max-2026-09-02", "qwen3.8-flash", "qwen3.8-27b"}, model)
	case "image_generation":
		return model == "qwen-image-2.0" || strings.HasPrefix(model, "qwen-image-2.0-")
	case "speech":
		return model == "qwen-audio-3.0-tts-flash" || model == "qwen3-tts-flash"
	default:
		return false
	}
}

func (n nativeUpstream) qwenTranscribe(ctx context.Context, model string, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	content := map[string]any{"type": "input_audio", "input_audio": map[string]string{"data": file.dataURI()}}
	response, err := n.postJSON(ctx, qwenMultimodalPath, map[string]any{
		"model":      model,
		"input":      map[string]any{"messages": []any{map[string]any{"role": "user", "content": []any{content}}}},
		"parameters": map[string]string{"format": "wav"},
	}, false, nil)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer response.Body.Close()
	var result struct {
		Code      string `json:"code"`
		RequestID string `json:"request_id"`
		Output    struct {
			Text *string `json:"text"`
		} `json:"output"`
		Usage struct {
			Duration *int `json:"duration"`
		} `json:"usage"`
	}
	if err := decodeNativeJSON(response.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	if result.Code != "" || result.Output.Text == nil || result.Usage.Duration == nil ||
		*result.Usage.Duration < 0 || float64(*result.Usage.Duration) > qwenAudioSeconds(file) {
		return MediaOutput{}, nil, "", invalidNative("invalid DashScope transcription result")
	}
	usage := OfficialUsage{"call": 1, "minute": float64(*result.Usage.Duration) / 60}
	return MediaOutput{Text: *result.Output.Text}, usage, result.RequestID, nil
}

func qwenAudioSeconds(file OfficialFile) float64 {
	return math.Ceil(wavSeconds(file.Data))
}

func (n nativeUpstream) qwenParsePDF(ctx context.Context, model string, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	req := &ChatRequest{
		Messages:  []Message{{Role: "user", Content: "Extract the document text in reading order."}},
		MaxTokens: 16_000, officialFiles: []OfficialFile{file}, officialCapability: "file_parse",
	}
	result, err := n.Chat(ctx, model, req)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	if result.FinishReason != "stop" {
		return MediaOutput{}, nil, "", invalidNative("DashScope PDF extraction did not finish")
	}
	if result.PDFPages <= 0 || result.PDFPages > qwenPDFMaxPages {
		return MediaOutput{}, nil, "", invalidNative("invalid DashScope page count")
	}
	usage := chatUsageUnits(result.officialTokens)
	usage["call"] = 1
	usage["page"] = float64(result.PDFPages)
	return MediaOutput{Text: result.Content}, usage, result.ID, nil
}

func (n nativeUpstream) qwenGenerateImage(ctx context.Context, model, prompt string) (MediaOutput, OfficialUsage, string, error) {
	response, err := n.postJSON(ctx, qwenMultimodalPath, map[string]any{
		"model": model,
		"input": map[string]any{"messages": []any{map[string]any{
			"role": "user", "content": []any{map[string]string{"text": prompt}},
		}}},
		"parameters": map[string]any{"n": 1, "size": "1024*1024"},
	}, false, nil)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer response.Body.Close()
	var result struct {
		Code      string `json:"code"`
		RequestID string `json:"request_id"`
		Output    struct {
			Choices []struct {
				Message struct {
					Content []struct {
						Image string `json:"image"`
					} `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		} `json:"output"`
		Usage struct {
			Images int `json:"image_count"`
		} `json:"usage"`
	}
	if err := decodeNativeJSON(response.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	if result.Code != "" || result.Usage.Images != 1 || len(result.Output.Choices) != 1 {
		return MediaOutput{}, nil, "", invalidNative("invalid DashScope image result")
	}
	var imageURL string
	for _, part := range result.Output.Choices[0].Message.Content {
		if part.Image == "" {
			continue
		}
		if imageURL != "" {
			return MediaOutput{}, nil, "", invalidNative("invalid DashScope image count")
		}
		imageURL = qwenMediaURL(part.Image)
		if imageURL == "" {
			return MediaOutput{}, nil, "", invalidNative("invalid DashScope image URL")
		}
	}
	if imageURL == "" {
		return MediaOutput{}, nil, "", invalidNative("missing DashScope image URL")
	}
	return MediaOutput{URL: imageURL, MediaType: "image/png"}, OfficialUsage{"call": 1, "image": 1}, result.RequestID, nil
}

func (n nativeUpstream) qwenSpeak(ctx context.Context, model string, input OfficialInput) (MediaOutput, OfficialUsage, string, error) {
	voice := input.Voice
	path := "/api/v1/services/audio/tts/SpeechSynthesizer"
	params := map[string]string{"text": input.Text, "format": "wav"}
	switch model {
	case "qwen-audio-3.0-tts-flash":
		if voice == "" {
			voice = "longanhuan_v3.6"
		}
	case "qwen3-tts-flash":
		path = qwenMultimodalPath
		delete(params, "format")
		if voice == "" {
			voice = "Cherry"
		}
	}
	params["voice"] = voice
	response, err := n.postJSON(ctx, path, map[string]any{"model": model, "input": params}, false, nil)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer response.Body.Close()
	var result struct {
		Code      string `json:"code"`
		RequestID string `json:"request_id"`
		Output    struct {
			FinishReason string `json:"finish_reason"`
			Audio        struct {
				URL string `json:"url"`
			} `json:"audio"`
		} `json:"output"`
		Usage struct {
			Characters int `json:"characters"`
		} `json:"usage"`
	}
	if err := decodeNativeJSON(response.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	audioURL := qwenMediaURL(result.Output.Audio.URL)
	if result.Code != "" || result.Output.FinishReason != "stop" || audioURL == "" || result.Usage.Characters <= 0 {
		return MediaOutput{}, nil, "", invalidNative("invalid DashScope speech result")
	}
	data, err := n.downloadQwenSpeech(ctx, audioURL)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	usage := OfficialUsage{"call": 1, "characters_1k": float64(result.Usage.Characters) / 1000}
	return MediaOutput{Data: data, MediaType: "audio/wav"}, usage, result.RequestID, nil
}

func (n nativeUpstream) downloadQwenSpeech(ctx context.Context, audioURL string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, audioURL, nil)
	if err != nil {
		return nil, invalidNative("invalid DashScope speech URL")
	}
	// Reuse the public-IP transport with a fresh, credential-free request.
	client := http.Client{
		Transport:     n.client.Transport,
		Timeout:       n.client.Timeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}
	response, err := client.Do(req)
	if err != nil {
		return nil, invalidNative("could not download DashScope speech result")
	}
	defer response.Body.Close()
	// Synthesis already succeeded. Treat failed downloads as bad results so
	// authentication or rate-limit errors cannot retry synthesis on another route.
	if response.StatusCode != http.StatusOK || response.ContentLength > maxQwenSpeechBytes {
		return nil, invalidNative("could not download DashScope speech result")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxQwenSpeechBytes+1))
	if err != nil || len(data) < 44 || len(data) > maxQwenSpeechBytes ||
		binary.LittleEndian.Uint32(data[4:8]) != uint32(len(data)-8) || wavSeconds(data) <= 0 {
		return nil, invalidNative("invalid DashScope speech audio")
	}
	return data, nil
}

// DashScope returns signed OSS media URLs, some with the HTTP scheme.
// The public OSS endpoint supports HTTPS with the same signed URL.
func qwenMediaURL(raw string) string {
	media, err := url.Parse(raw)
	if err != nil || media.User != nil || media.Port() != "" || media.Fragment != "" ||
		(media.Scheme != "http" && media.Scheme != "https") || media.Path == "" {
		return ""
	}
	bucket, oss, valid := strings.Cut(strings.ToLower(media.Hostname()), ".")
	if !valid || !strings.HasPrefix(bucket, "dashscope-") ||
		!strings.HasPrefix(oss, "oss-") || !strings.HasSuffix(oss, ".aliyuncs.com") {
		return ""
	}
	service := strings.TrimSuffix(oss, ".aliyuncs.com")
	if strings.Contains(service, ".") || strings.HasSuffix(service, "-internal") {
		return ""
	}
	media.Scheme = "https"
	return media.String()
}

func qwenProbePDF() OfficialFile {
	const stream = "BT /F1 12 Tf 32 64 Td (Qiyao test) Tj ET\n"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 144 144] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(stream), stream),
	}
	var pdf strings.Builder
	pdf.WriteString("%PDF-1.4\n")
	offsets := make([]int, len(objects))
	for index, object := range objects {
		offsets[index] = pdf.Len()
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", index+1, object)
	}
	xref := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, xref)
	return OfficialFile{Name: "probe.pdf", MimeType: "application/pdf", Data: []byte(pdf.String())}
}
