package httpapi

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/netguard"
	"github.com/google/uuid"
)

const (
	webhookMaxAttempts   = 3
	webhookDeliveryLimit = 10 * time.Second
)

// generateWebhookSecret 生成 32 字节随机密钥，回调签名使用。
// 密钥只在创建响应中出现一次，列表接口只返回配置元数据。
func generateWebhookSecret() (string, error) {
	buffer := make([]byte, 32)
	if _, err := rand.Read(buffer); err != nil {
		return "", fmt.Errorf("generate webhook secret: %w", err)
	}
	return hex.EncodeToString(buffer), nil
}

// validateWebhookURL 校验回调地址。默认拒绝内网、回环与链路本地地址，
// 防止回调配置成为 SSRF 入口；本地开发可通过 WEBHOOK_ALLOW_PRIVATE 显式放开。
func validateWebhookURL(raw string, allowPrivate bool) error {
	return netguard.ValidatePublicURL(raw, allowPrivate)
}

// signWebhookPayload 生成 Stripe 风格的签名：t=<unix>,v1=<hmac-sha256(secret, "t.body")>。
// 接收方应校验时间戳在可接受窗口内，并用常量时间比较签名，防止重放。
func signWebhookPayload(secret, timestamp string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(timestamp))
	mac.Write([]byte("."))
	mac.Write(body)
	return "t=" + timestamp + ",v1=" + hex.EncodeToString(mac.Sum(nil))
}

type desktopWebhookPayload struct {
	Event      string             `json:"event"`
	DeliveryID string             `json:"deliveryId"`
	CreatedAt  time.Time          `json:"createdAt"`
	Task       domain.DesktopTask `json:"task"`
}

// deliverDesktopWebhooks 异步投递任务终态事件。失败会重试，但不会阻塞任务完成。
func (m *desktopHandlers) deliverDesktopWebhooks(task domain.DesktopTask) {
	if !domain.IsTerminalDesktopTask(task.Status) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), webhookDeliveryLimit)
	defer cancel()
	webhooks, err := m.store.ListActiveDesktopWebhooks(ctx, task.OrgID)
	if err != nil {
		m.logger.Warn("list desktop webhooks failed", "org_id", task.OrgID, "err", err)
		return
	}
	for _, webhook := range webhooks {
		if !containsString(webhook.Events, domain.DesktopEventTaskFinished) {
			continue
		}
		go m.deliverDesktopWebhook(webhook, task)
	}
}

func (m *desktopHandlers) deliverDesktopWebhook(webhook domain.DesktopWebhook, task domain.DesktopTask) {
	payload := desktopWebhookPayload{
		Event:      domain.DesktopEventTaskFinished,
		DeliveryID: uuid.NewString(),
		CreatedAt:  time.Now().UTC(),
		Task:       task,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		m.logger.Warn("encode desktop webhook payload failed", "webhook_id", webhook.ID, "err", err)
		return
	}

	var lastStatus int
	lastError := ""
	for attempt := 1; attempt <= webhookMaxAttempts; attempt++ {
		timestamp := strconv.FormatInt(time.Now().Unix(), 10)
		req, err := http.NewRequest(http.MethodPost, webhook.URL, bytes.NewReader(body))
		if err != nil {
			lastError = err.Error()
			break
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "DEOS-Webhook/1.0")
		req.Header.Set("X-DEOS-Event", domain.DesktopEventTaskFinished)
		req.Header.Set("X-DEOS-Delivery", payload.DeliveryID)
		req.Header.Set("X-DEOS-Timestamp", timestamp)
		req.Header.Set("X-DEOS-Signature", signWebhookPayload(webhook.Secret, timestamp, body))

		resp, err := m.webhookClient.Do(req)
		if err != nil {
			lastStatus = 0
			lastError = err.Error()
		} else {
			lastStatus = resp.StatusCode
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
			resp.Body.Close()
			lastError = ""
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				break
			}
			lastError = fmt.Sprintf("回调返回 %d", resp.StatusCode)
		}
		if attempt < webhookMaxAttempts {
			time.Sleep(time.Duration(attempt) * 500 * time.Millisecond)
		}
	}

	recordCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := m.store.RecordDesktopWebhookDelivery(
		recordCtx, webhook.OrgID, webhook.ID, lastStatus, truncate(lastError, 300),
	); err != nil {
		m.logger.Warn("record desktop webhook delivery failed", "webhook_id", webhook.ID, "err", err)
	}
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.ToValidUTF8(value[:limit], "") + "…"
}
