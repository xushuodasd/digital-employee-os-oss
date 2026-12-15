package domain

import (
	"encoding/json"
	"time"
)

// PersonalAppVersion is an immutable candidate. Definition is omitted from
// history listings and returned when a particular version is read.
type PersonalAppVersion struct {
	ID            string          `json:"id"`
	AppID         string          `json:"appId"`
	VersionNumber int             `json:"versionNumber"`
	Definition    json.RawMessage `json:"definition,omitempty"`
	CreatedAt     time.Time       `json:"createdAt"`
}

// PersonalAppRelease is the version currently opened from the app launcher.
type PersonalAppRelease struct {
	AppID       string    `json:"appId"`
	VersionID   string    `json:"versionId"`
	PublishedAt time.Time `json:"publishedAt"`
}
