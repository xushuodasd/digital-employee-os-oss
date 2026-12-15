package domain

import "time"

// WorkspaceAIKey 是个人工作区的 AI 访问密钥元数据。数据库只保存令牌哈希与
// AES-256-GCM 密文，明文只在创建或轮换响应中出现一次。
type WorkspaceAIKey struct {
	ID                string     `json:"id"`
	OrgID             string     `json:"-"`
	UserID            string     `json:"userId"`
	WorkspaceID       string     `json:"workspaceId"`
	Name              string     `json:"name"`
	Prefix            string     `json:"prefix"`
	Status            string     `json:"status"`
	AllowedModels     []string   `json:"allowedModels"`
	MonthlyTokenLimit int64      `json:"monthlyTokenLimit"`
	TokensUsed        int64      `json:"tokensUsed"`
	QuotaResetAt      *time.Time `json:"quotaResetAt,omitempty"`
	ExpiresAt         *time.Time `json:"expiresAt,omitempty"`
	LastUsedAt        *time.Time `json:"lastUsedAt,omitempty"`
	CreatedAt         time.Time  `json:"createdAt"`
	RotatedAt         time.Time  `json:"rotatedAt"`

	// TokenHash 只用于存储层按哈希解析（SHA-256 十六进制），不序列化也不回传客户端。
	TokenHash string `json:"-"`
	// SecretCiphertext 是 AES-256-GCM 密文，仅用于向容器注入令牌，不序列化。
	SecretCiphertext string `json:"-"`
}
