package feishu

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/netguard"
)

// Client 发送飞书群自定义机器人消息。
// 默认拒绝内网地址，避免租户配置的 Webhook 成为 SSRF 入口。
type Client struct {
	httpClient   *http.Client
	allowPrivate bool
}

// Card 是一张经营汇报卡片的内容。
type Card struct {
	Title   string
	Summary string
	Lines   []string
	Footer  string
}

func NewClient(allowPrivate bool) *Client {
	return &Client{
		httpClient:   &http.Client{Timeout: 8 * time.Second},
		allowPrivate: allowPrivate,
	}
}

type customBotPayload struct {
	Timestamp string         `json:"timestamp,omitempty"`
	Sign      string         `json:"sign,omitempty"`
	MsgType   string         `json:"msg_type"`
	Card      map[string]any `json:"card"`
}

type customBotResponse struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
}

// SendReportCard 向飞书群机器人推送汇报卡片。
func (c *Client) SendReportCard(ctx context.Context, targetURL, secret string, card Card) error {
	if err := netguard.ValidatePublicURL(targetURL, c.allowPrivate); err != nil {
		return err
	}
	payload := customBotPayload{
		MsgType: "interactive",
		Card:    cardElements(card),
	}
	if secret != "" {
		timestamp := strconv.FormatInt(time.Now().Unix(), 10)
		payload.Timestamp = timestamp
		payload.Sign = Sign(timestamp, secret)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode feishu card: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build feishu request: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "DEOS-Report/1.0")

	response, err := c.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("feishu request failed: %w", err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("飞书返回 %d: %s", response.StatusCode, truncate(string(raw), 200))
	}
	var result customBotResponse
	if len(raw) > 0 && json.Unmarshal(raw, &result) == nil && result.Code != 0 {
		return fmt.Errorf("飞书返回错误 %d: %s", result.Code, result.Msg)
	}
	return nil
}

// Sign 计算飞书自定义机器人签名：base64(HMAC-SHA256(key=timestamp+"\n"+secret, data=""))。
func Sign(timestamp, secret string) string {
	mac := hmac.New(sha256.New, []byte(timestamp+"\n"+secret))
	mac.Write(nil)
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

func cardElements(card Card) map[string]any {
	elements := make([]map[string]any, 0, len(card.Lines)+3)
	if strings.TrimSpace(card.Summary) != "" {
		elements = append(elements, map[string]any{
			"tag":  "div",
			"text": map[string]any{"tag": "lark_md", "content": card.Summary},
		})
	}
	if len(card.Lines) > 0 {
		elements = append(elements, map[string]any{"tag": "hr"})
		for _, line := range card.Lines {
			elements = append(elements, map[string]any{
				"tag":  "div",
				"text": map[string]any{"tag": "lark_md", "content": line},
			})
		}
	}
	footer := card.Footer
	if footer == "" {
		footer = "DEOS 智能经营系统"
	}
	elements = append(elements, map[string]any{
		"tag":      "note",
		"elements": []map[string]any{{"tag": "plain_text", "content": footer}},
	})
	return map[string]any{
		"config": map[string]any{"wide_screen_mode": true},
		"header": map[string]any{
			"template": "blue",
			"title":    map[string]any{"tag": "plain_text", "content": card.Title},
		},
		"elements": elements,
	}
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.ToValidUTF8(value[:limit], "") + "…"
}
