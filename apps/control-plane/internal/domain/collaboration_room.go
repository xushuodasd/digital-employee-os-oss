package domain

import (
	"encoding/json"
	"time"
)

type CollaborationRoom struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	OwnerID   string    `json:"ownerId"`
	CreatedAt time.Time `json:"createdAt"`
}

type CollaborationMember struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
}

type CollaborationWhiteboard struct {
	Revision int64           `json:"revision"`
	Data     json.RawMessage `json:"data"`
}

type CollaborationMessage struct {
	ID        string    `json:"id"`
	AuthorID  string    `json:"authorId"`
	Body      string    `json:"body"`
	ClientID  string    `json:"clientId"`
	CreatedAt time.Time `json:"createdAt"`
}

type CollaborationMessagePage struct {
	Messages   []CollaborationMessage `json:"messages"`
	NextBefore string                 `json:"nextBefore"`
}

type CollaborationArtifact struct {
	ID                string    `json:"id"`
	Name              string    `json:"name"`
	SourceWorkspaceID string    `json:"sourceWorkspaceId"`
	SourcePath        string    `json:"sourcePath"`
	SourceAuthorID    string    `json:"sourceAuthorId,omitempty"`
	SourceRunID       string    `json:"sourceRunId,omitempty"`
	SourceSkill       string    `json:"sourceSkill,omitempty"`
	SharedBy          string    `json:"sharedBy"`
	CreatedAt         time.Time `json:"createdAt"`
}
