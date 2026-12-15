package domain

import (
	"encoding/json"
	"time"
)

// 个人应用的容量边界。单条记录按请求中的 JSON 字节数计算，总字节数
// 按同样口径累计；条数上限在应用内串行校验，避免并发写入绕过配额。
const (
	PersonalAppNameMaxLength        = 80
	PersonalAppDescriptionMaxLength = 500
	PersonalAppRecordMaxBytes       = 64 * 1024
	PersonalAppMaxRecords           = 1000
	PersonalAppMaxTotalBytes        = 8 * 1024 * 1024
)

// PersonalApp is a private application owned by one account inside its
// personal workspace. The stable UUID survives application version changes.
type PersonalApp struct {
	ID                string    `json:"id"`
	OrgID             string    `json:"orgId"`
	OwnerUserID       string    `json:"-"`
	WorkspaceID       string    `json:"workspaceId"`
	Name              string    `json:"name"`
	Description       string    `json:"description"`
	ReleasedVersionID string    `json:"releasedVersionId,omitempty"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

// PersonalAppInput is the validated creation payload for a personal app.
type PersonalAppInput struct {
	WorkspaceID string
	Name        string
	Description string
}

// PersonalAppRecord is one platform-hosted JSON document inside an app.
// OrgID and OwnerUserID are filled by the store for boundary checks but are
// not part of the client contract.
type PersonalAppRecord struct {
	ID          string          `json:"id"`
	OrgID       string          `json:"-"`
	OwnerUserID string          `json:"-"`
	AppID       string          `json:"appId"`
	Data        json.RawMessage `json:"data"`
	SizeBytes   int             `json:"sizeBytes"`
	Version     int64           `json:"version"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
}
