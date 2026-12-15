package store

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/deos/control-plane/internal/domain"
)

type CollaborationRoomScope struct {
	OrgID  string
	UserID string
	RoomID string
}

type CollaborationStore interface {
	ListCollaborationRooms(context.Context, string, string) ([]domain.CollaborationRoom, error)
	CreateCollaborationRoom(context.Context, string, string, string) (domain.CollaborationRoom, error)
	ListCollaborationMembers(context.Context, CollaborationRoomScope) ([]domain.CollaborationMember, error)
	SetCollaborationMember(context.Context, CollaborationRoomScope, string, bool) error
	ListCollaborationMessages(context.Context, CollaborationRoomScope, string, int) (domain.CollaborationMessagePage, error)
	AppendCollaborationMessage(context.Context, CollaborationRoomScope, string, string) (domain.CollaborationMessage, error)
	GetCollaborationWhiteboard(context.Context, CollaborationRoomScope) (domain.CollaborationWhiteboard, error)
	SaveCollaborationWhiteboard(context.Context, CollaborationRoomScope, domain.CollaborationWhiteboard) (domain.CollaborationWhiteboard, error)
	ListCollaborationArtifacts(context.Context, CollaborationRoomScope) ([]domain.CollaborationArtifact, error)
	GetCollaborationArtifact(context.Context, CollaborationRoomScope, string) (domain.CollaborationArtifact, error)
	// SaveCollaborationArtifact calls copyContent after checking room membership.
	// It publishes metadata only after a successful copy.
	SaveCollaborationArtifact(context.Context, CollaborationRoomScope, string, domain.CollaborationArtifact, func(string) error) (domain.CollaborationArtifact, error)
}

func initialCollaborationWhiteboard() domain.CollaborationWhiteboard {
	return domain.CollaborationWhiteboard{Data: json.RawMessage(`{}`)}
}

func validateCollaborationWhiteboard(board domain.CollaborationWhiteboard) error {
	return validateOfficialAppState(domain.OfficialAppUserState(board))
}

func collaborationMessagePage(messages []domain.CollaborationMessage, limit int) domain.CollaborationMessagePage {
	page := domain.CollaborationMessagePage{Messages: messages}
	if len(messages) > limit {
		page.Messages = messages[:limit]
		page.NextBefore = page.Messages[limit-1].ID
	}
	slices.Reverse(page.Messages)
	return page
}

func sameCollaborationShare(current, requested domain.CollaborationArtifact) bool {
	return current.SourceWorkspaceID == requested.SourceWorkspaceID &&
		current.SourcePath == requested.SourcePath && current.SourceRunID == requested.SourceRunID
}
