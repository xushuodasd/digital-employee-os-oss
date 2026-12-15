package gateway

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/deos/ai-gateway/internal/config"
)

type MediaOutput struct {
	Text      string                 `json:"text,omitempty"`
	Pages     []MediaPage            `json:"pages,omitempty"`
	MediaType string                 `json:"mediaType,omitempty"`
	Data      []byte                 `json:"data,omitempty"`
	URL       string                 `json:"url,omitempty"`
	Video     *OfficialVideoMetadata `json:"video,omitempty"`
}

type MediaPage struct {
	Index int    `json:"index"`
	Text  string `json:"text"`
}

func nativeCapabilitySupported(protocol, capability string) bool {
	if protocol == "minimax" {
		return capability == "video_generation"
	}
	if protocol == "openai_compatible" {
		return capability == "chat" || capability == "tools" || capability == "image_understanding"
	}
	switch capability {
	case "chat", "reasoning", "tools", "image_understanding":
		return true
	case "web_search", "file_parse", "transcription":
		return slices.Contains([]string{"deepseek", "openai", "glm", "qwen"}, protocol)
	case "video_understanding":
		return protocol == "qwen"
	case "image_generation":
		return protocol == "openai" || protocol == "glm" || protocol == "qwen"
	case "speech":
		return protocol == "deepseek" || protocol == "glm" || protocol == "qwen"
	}
	return false
}

// Filter inputs before consulting route health so a compatible route at capacity
// produces an availability error, even when incompatible routes are idle.
func officialMediaRoutes(routes []config.OfficialTarget, capability string, input OfficialInput) ([]config.OfficialTarget, *Error) {
	eligible := make([]config.OfficialTarget, 0, len(routes))
	rejectedInput := false
	for _, route := range routes {
		if !slices.Contains(route.Verified, capability) || !nativeCapabilitySupported(route.Protocol, capability) ||
			(route.Protocol == "minimax" && route.UpstreamModel != minimaxH3) ||
			(route.Protocol == "qwen" && !qwenMediaModelSupported(route.UpstreamModel, capability)) ||
			(route.Protocol == "glm" && capability == "file_parse" && route.UpstreamModel != "glm-ocr") {
			continue
		}
		if nativeMediaInputError(route.Protocol, route.UpstreamModel, capability, input) != "" {
			rejectedInput = true
			continue
		}
		eligible = append(eligible, route)
	}
	if len(eligible) == 0 && rejectedInput {
		return nil, newError(400, "invalid_request", "attachment or text is incompatible with the configured routes for this capability")
	}
	return eligible, nil
}

func nativeMediaInputError(protocol, model, capability string, input OfficialInput) string {
	if protocol != "glm" && protocol != "qwen" {
		return ""
	}
	switch capability {
	case "transcription":
		duration := wavSeconds(input.Attachments[0].Data)
		if protocol == "glm" && (duration <= 0 || duration > 30) {
			return "GLM transcription requires WAV audio of at most 30 seconds"
		}
		if protocol == "qwen" && (duration <= 0 || duration > 300) {
			return "DashScope transcription requires a WAV file of at most five minutes"
		}
	case "file_parse":
		file := input.Attachments[0]
		if protocol == "qwen" && file.MimeType != "application/pdf" {
			return "DashScope document parsing requires a PDF"
		}
		if protocol == "glm" && model == "glm-ocr" {
			switch file.MimeType {
			case "application/pdf":
			case "image/jpeg", "image/png":
				if len(file.Data) > 10_000_000 {
					return "GLM OCR images must be at most 10 MB"
				}
			default:
				return "unsupported GLM OCR file type"
			}
		}
	case "speech":
		if protocol == "glm" && utf8.RuneCountInString(input.Text) > 1024 {
			return "GLM speech input must be at most 1024 characters"
		}
		if protocol == "qwen" && model == "qwen3-tts-flash" && utf8.RuneCountInString(input.Text) > 600 {
			return "DashScope speech input exceeds 600 characters"
		}
	}
	return ""
}

func (n nativeUpstream) media(ctx context.Context, model, capability string, input OfficialInput) (MediaOutput, OfficialUsage, string, error) {
	if n.target.Protocol == "qwen" && !qwenMediaModelSupported(model, capability) {
		return MediaOutput{}, nil, "", invalidNative("unsupported DashScope media model")
	}
	if reason := nativeMediaInputError(n.target.Protocol, model, capability, input); reason != "" {
		return MediaOutput{}, nil, "", invalidNative(reason)
	}
	switch capability {
	case "transcription":
		return n.transcribe(ctx, model, input.Attachments[0])
	case "file_parse":
		return n.parseFile(ctx, model, input.Attachments[0])
	case "image_generation":
		return n.generateImage(ctx, model, input.Text)
	case "speech":
		return n.speak(ctx, model, input)
	case "video_generation":
		options, ok := minimaxVideoOptions(input)
		if !ok {
			return MediaOutput{}, nil, "", invalidNative("invalid MiniMax video input")
		}
		id, err := n.createMinimaxVideo(ctx, model, input, options)
		if err != nil {
			return MediaOutput{}, nil, "", err
		}
		output, usage, err := n.waitMinimaxVideo(ctx, id, func(task minimaxVideoTask) (MediaOutput, OfficialUsage, error) {
			return n.minimaxVideoResult(ctx, task, options)
		})
		return output, usage, id, err
	default:
		return MediaOutput{}, nil, "", invalidNative("unknown media capability")
	}
}

func (n nativeUpstream) multipart(ctx context.Context, path string, file OfficialFile, fields map[string]string) (*http.Response, error) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for name, value := range fields {
		if err := writer.WriteField(name, value); err != nil {
			return nil, invalidNative("could not encode upstream form")
		}
	}
	var part io.Writer
	var err error
	if n.target.Protocol == "openai" {
		header := make(textproto.MIMEHeader)
		header.Set("Content-Disposition", multipart.FileContentDisposition("file", file.Name))
		header.Set("Content-Type", file.MimeType)
		part, err = writer.CreatePart(header)
	} else {
		part, err = writer.CreateFormFile("file", file.Name)
	}
	if err != nil {
		return nil, invalidNative("could not encode upstream attachment")
	}
	if _, err := part.Write(file.Data); err != nil {
		return nil, invalidNative("could not encode upstream file")
	}
	if err := writer.Close(); err != nil {
		return nil, invalidNative("could not finalize upstream form")
	}
	return n.request(ctx, http.MethodPost, path, &body, writer.FormDataContentType(), false, nil)
}

func (n nativeUpstream) transcribe(ctx context.Context, model string, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	path, fields := "", map[string]string{"model": model}
	switch n.target.Protocol {
	case "qwen":
		return n.qwenTranscribe(ctx, model, file)
	case "deepseek":
		path, fields = "/v1/tools/asr", nil
	case "glm":
		return n.glmTranscribe(ctx, model, file)
	case "openai":
		path = "/v1/audio/transcriptions"
		if model == "gpt-4o-transcribe-diarize" {
			fields["chunking_strategy"] = "auto"
		}
	default:
		return MediaOutput{}, nil, "", invalidNative("unsupported transcription protocol")
	}
	response, err := n.multipart(ctx, path, file, fields)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer response.Body.Close()
	if n.target.Protocol == "openai" {
		var result struct {
			Text *string `json:"text"`
		}
		if err := decodeNativeJSON(response.Body, &result); err != nil {
			return MediaOutput{}, nil, "", err
		}
		if result.Text == nil {
			return MediaOutput{}, nil, "", invalidNative("upstream omitted the transcript")
		}
		// OpenAI may omit duration from the transcript. Bill the validated
		// input WAV duration, which is also the quantity reserved before upload.
		usage := OfficialUsage{"call": 1, "minute": wavSeconds(file.Data) / 60}
		return MediaOutput{Text: *result.Text}, usage, response.Header.Get("X-Request-Id"), nil
	}
	var result struct {
		ID         string  `json:"id"`
		RequestID  string  `json:"request_id"`
		Text       string  `json:"text"`
		Duration   float64 `json:"duration"`
		DurationMS int64   `json:"duration_ms"`
		Usage      struct {
			Seconds float64 `json:"seconds"`
		} `json:"usage"`
	}
	if err := decodeNativeJSON(response.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	if result.ID == "" {
		result.ID = result.RequestID
	}
	duration := max(result.Duration, result.Usage.Seconds, float64(result.DurationMS)/1000)
	usage := OfficialUsage{"call": 1}
	if duration > 0 && duration <= wavSeconds(file.Data)+2 {
		usage["minute"] = duration / 60
	}
	return MediaOutput{Text: result.Text}, usage, result.ID, nil
}

func (n nativeUpstream) parseFile(ctx context.Context, model string, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	switch n.target.Protocol {
	case "qwen":
		return n.qwenParsePDF(ctx, model, file)
	case "glm":
		return n.glmParseFile(ctx, model, file)
	case "deepseek":
		response, err := n.multipart(ctx, "/v1/tools/ocr", file, map[string]string{"purpose": "text_recognition"})
		if err != nil {
			return MediaOutput{}, nil, "", err
		}
		defer response.Body.Close()
		var result struct {
			ID        string      `json:"id"`
			PageCount int         `json:"page_count"`
			Pages     []MediaPage `json:"pages"`
		}
		if err := decodeNativeJSON(response.Body, &result); err != nil {
			return MediaOutput{}, nil, "", err
		}
		if result.PageCount <= 0 || result.PageCount > 200 || result.PageCount != len(result.Pages) {
			return MediaOutput{}, nil, "", invalidNative("invalid upstream page count")
		}
		return MediaOutput{Pages: result.Pages}, OfficialUsage{"call": 1, "page": float64(result.PageCount)}, result.ID, nil
	case "openai":
		req := &ChatRequest{Messages: []Message{{Role: "user", Content: "Extract the document text in reading order."}},
			MaxTokens: 16_000, officialFiles: []OfficialFile{file}}
		result, err := n.Chat(ctx, model, req)
		if err != nil {
			return MediaOutput{}, nil, "", err
		}
		usage := chatUsageUnits(result.officialTokens)
		usage["call"] = 1
		return MediaOutput{Text: result.Content}, usage, result.ID, nil
	default:
		return MediaOutput{}, nil, "", invalidNative("unsupported file parsing protocol")
	}
}

func (n nativeUpstream) generateImage(ctx context.Context, model, text string) (MediaOutput, OfficialUsage, string, error) {
	if n.target.Protocol == "qwen" {
		return n.qwenGenerateImage(ctx, model, text)
	}
	path := "/v1/images/generations"
	payload := map[string]any{"model": model, "prompt": text, "size": "1024x1024"}
	if n.target.Protocol == "glm" {
		path = "/api/paas/v4/images/generations"
	} else if n.target.Protocol != "openai" {
		return MediaOutput{}, nil, "", invalidNative("unsupported image generation protocol")
	}
	response, err := n.postJSON(ctx, path, payload, false, nil)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer response.Body.Close()
	var result struct {
		ID   string `json:"id"`
		Data []struct {
			URL string `json:"url"`
			B64 []byte `json:"b64_json"`
		} `json:"data"`
	}
	if err := decodeNativeJSON(response.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	if len(result.Data) != 1 || (len(result.Data[0].B64) == 0 && !strings.HasPrefix(result.Data[0].URL, "https://")) {
		return MediaOutput{}, nil, "", invalidNative("invalid upstream image result")
	}
	output := MediaOutput{MediaType: "image/png", Data: result.Data[0].B64, URL: result.Data[0].URL}
	if result.ID == "" {
		result.ID = response.Header.Get("X-Request-Id")
	}
	return output, OfficialUsage{"call": 1, "image": 1}, result.ID, nil
}

func (n nativeUpstream) speak(ctx context.Context, model string, input OfficialInput) (MediaOutput, OfficialUsage, string, error) {
	var path string
	var payload map[string]any
	switch n.target.Protocol {
	case "qwen":
		return n.qwenSpeak(ctx, model, input)
	case "deepseek":
		path = "/v1/tools/tts"
		payload = map[string]any{"text": input.Text, "format": "wav"}
		if input.Voice != "" {
			payload["voice_id"] = input.Voice
		}
	case "glm":
		path = "/api/paas/v4/audio/speech"
		voice := input.Voice
		if voice == "" {
			voice = "tongtong"
		}
		payload = map[string]any{"model": model, "input": input.Text, "voice": voice, "response_format": "wav"}
	default:
		return MediaOutput{}, nil, "", invalidNative("unsupported speech protocol")
	}
	response, err := n.postJSON(ctx, path, payload, false, nil)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxOfficialUpstreamBody+1))
	if err != nil || len(data) < 44 || len(data) > maxOfficialUpstreamBody ||
		string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return MediaOutput{}, nil, "", invalidNative("invalid upstream audio result")
	}
	usage := OfficialUsage{"call": 1, "characters_1k": float64(utf8.RuneCountInString(input.Text)) / 1000}
	return MediaOutput{Data: data, MediaType: "audio/wav"}, usage, response.Header.Get("X-Request-Id"), nil
}

func officialProbe(capability string) OfficialInput {
	input := OfficialInput{
		ChatRequest: ChatRequest{MaxTokens: 128, Messages: []Message{{Role: "user", Content: "Reply with OK."}}},
		Text:        "Hello",
	}
	switch capability {
	case "tools":
		input.Messages[0].Content = "Call the probe function with value OK; do not answer with text."
		input.Tools = json.RawMessage("[{\"type\":\"function\",\"function\":{\"name\":\"probe\",\"parameters\":{\"type\":\"object\",\"properties\":{\"value\":{\"type\":\"string\"}},\"required\":[\"value\"]}}}]")
		input.ToolChoice = json.RawMessage("{\"type\":\"function\",\"function\":{\"name\":\"probe\"}}")
	case "web_search":
		input.Messages[0].Content = "Use web search once to find the official Qiyao-independent example.com page."
	case "file_parse", "image_understanding", "video_understanding":
		img := image.NewRGBA(image.Rect(0, 0, 64, 64))
		for y := range 64 {
			for x := range 64 {
				img.Set(x, y, color.RGBA{R: 50, G: 125, B: 240, A: 255})
			}
		}
		var data bytes.Buffer
		_ = png.Encode(&data, img)
		file := OfficialFile{Name: "probe.png", MimeType: "image/png", Data: data.Bytes()}
		input.Attachments = []OfficialFile{file}
		input.Messages[0].Content = "Name the dominant color."
		if capability == "video_understanding" {
			input.Attachments = []OfficialFile{file, file, file, file}
		}
	case "transcription":
		input.Attachments = []OfficialFile{{Name: "probe.wav", MimeType: "audio/wav", Data: probeWAV()}}
	}
	return input
}

func probeWAV() []byte {
	const sampleRate = 16000
	size := 2 * sampleRate
	data := make([]byte, 44+size)
	copy(data, "RIFF")
	binary.LittleEndian.PutUint32(data[4:], uint32(len(data)-8))
	copy(data[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(data[16:], 16)
	binary.LittleEndian.PutUint16(data[20:], 1)
	binary.LittleEndian.PutUint16(data[22:], 1)
	binary.LittleEndian.PutUint32(data[24:], sampleRate)
	binary.LittleEndian.PutUint32(data[28:], sampleRate*2)
	binary.LittleEndian.PutUint16(data[32:], 2)
	binary.LittleEndian.PutUint16(data[34:], 16)
	copy(data[36:], "data")
	binary.LittleEndian.PutUint32(data[40:], uint32(size))
	return data
}
