package store

import (
	"bytes"
	"context"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

type memoryCollaborationRoom struct {
	orgID      string
	room       domain.CollaborationRoom
	members    map[string]bool
	messages   []domain.CollaborationMessage
	whiteboard domain.CollaborationWhiteboard
	artifacts  []domain.CollaborationArtifact
	shares     map[memoryCollaborationShareKey]memoryCollaborationShare
}

func (m *Memory) GetCollaborationWhiteboard(_ context.Context, scope CollaborationRoomScope) (domain.CollaborationWhiteboard, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return domain.CollaborationWhiteboard{}, err
	}
	board := room.whiteboard
	if board.Revision == 0 {
		return initialCollaborationWhiteboard(), nil
	}
	board.Data = bytes.Clone(board.Data)
	return board, nil
}

func (m *Memory) SaveCollaborationWhiteboard(
	_ context.Context, scope CollaborationRoomScope, board domain.CollaborationWhiteboard,
) (domain.CollaborationWhiteboard, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return domain.CollaborationWhiteboard{}, err
	}
	if err := validateCollaborationWhiteboard(board); err != nil {
		return domain.CollaborationWhiteboard{}, err
	}
	if room.whiteboard.Revision != board.Revision {
		return domain.CollaborationWhiteboard{}, ErrVersionConflict
	}
	board.Revision++
	room.whiteboard = domain.CollaborationWhiteboard{Revision: board.Revision, Data: bytes.Clone(board.Data)}
	return board, nil
}

type memoryCollaborationShareKey struct {
	userID   string
	clientID string
}

type memoryCollaborationShare struct {
	artifact domain.CollaborationArtifact
	ready    bool
}

func (m *Memory) collaborationUserActive(orgID, userID string) bool {
	u, found := m.users[userID]
	return found && u.OrgID == orgID && userStatus(u.Status) == "active"
}

func (m *Memory) collaborationRoom(scope CollaborationRoomScope) (*memoryCollaborationRoom, error) {
	room := m.collaborationRooms[scope.RoomID]
	if room == nil || room.orgID != scope.OrgID || !room.members[scope.UserID] ||
		!m.collaborationUserActive(scope.OrgID, scope.UserID) {
		return nil, ErrNotFound
	}
	return room, nil
}

func (m *Memory) ListCollaborationRooms(_ context.Context, orgID, userID string) ([]domain.CollaborationRoom, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if !m.collaborationUserActive(orgID, userID) {
		return nil, ErrNotFound
	}
	rooms := []domain.CollaborationRoom{}
	for _, room := range m.collaborationRooms {
		if room.orgID == orgID && room.members[userID] {
			rooms = append(rooms, room.room)
		}
	}
	sort.Slice(rooms, func(i, j int) bool { return rooms[i].CreatedAt.After(rooms[j].CreatedAt) })
	return rooms, nil
}

func (m *Memory) CreateCollaborationRoom(_ context.Context, orgID, userID, name string) (domain.CollaborationRoom, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.collaborationUserActive(orgID, userID) {
		return domain.CollaborationRoom{}, ErrNotFound
	}
	room := domain.CollaborationRoom{ID: uuid.NewString(), Name: name, OwnerID: userID, CreatedAt: time.Now().UTC()}
	if m.collaborationRooms == nil {
		m.collaborationRooms = make(map[string]*memoryCollaborationRoom)
	}
	m.collaborationRooms[room.ID] = &memoryCollaborationRoom{
		orgID: orgID, room: room, members: map[string]bool{userID: true},
	}
	return room, nil
}

func (m *Memory) ListCollaborationMembers(_ context.Context, scope CollaborationRoomScope) ([]domain.CollaborationMember, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return nil, err
	}
	members := []domain.CollaborationMember{}
	for userID := range room.members {
		if m.collaborationUserActive(scope.OrgID, userID) {
			members = append(members, domain.CollaborationMember{UserID: userID, DisplayName: m.users[userID].DisplayName})
		}
	}
	sort.Slice(members, func(i, j int) bool {
		if members[i].DisplayName == members[j].DisplayName {
			return members[i].UserID < members[j].UserID
		}
		return members[i].DisplayName < members[j].DisplayName
	})
	return members, nil
}

func (m *Memory) SetCollaborationMember(_ context.Context, scope CollaborationRoomScope, userID string, add bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return err
	}
	if room.room.OwnerID != scope.UserID {
		return ErrForbidden
	}
	if add {
		if !m.collaborationUserActive(scope.OrgID, userID) {
			return ErrNotFound
		}
		room.members[userID] = true
	} else {
		if userID == room.room.OwnerID {
			return ErrConflict
		}
		delete(room.members, userID)
	}
	return nil
}

func (m *Memory) ListCollaborationMessages(
	_ context.Context, scope CollaborationRoomScope, before string, limit int,
) (domain.CollaborationMessagePage, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return domain.CollaborationMessagePage{}, err
	}
	end := len(room.messages)
	if before != "" {
		end = -1
		for i, message := range room.messages {
			if message.ID == before {
				end = i
				break
			}
		}
		if end < 0 {
			return domain.CollaborationMessagePage{}, ErrNotFound
		}
	}
	newest := make([]domain.CollaborationMessage, 0, min(end, limit+1))
	for i := end - 1; i >= 0 && len(newest) <= limit; i-- {
		newest = append(newest, room.messages[i])
	}
	return collaborationMessagePage(newest, limit), nil
}

func (m *Memory) AppendCollaborationMessage(
	_ context.Context, scope CollaborationRoomScope, body, clientID string,
) (domain.CollaborationMessage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return domain.CollaborationMessage{}, err
	}
	for _, message := range room.messages {
		if message.AuthorID == scope.UserID && message.ClientID == clientID {
			if message.Body != body {
				return domain.CollaborationMessage{}, ErrIdempotencyConflict
			}
			return message, nil
		}
	}
	message := domain.CollaborationMessage{
		ID: uuid.NewString(), Body: body, ClientID: clientID, AuthorID: scope.UserID, CreatedAt: time.Now().UTC(),
	}
	room.messages = append(room.messages, message)
	return message, nil
}

func (m *Memory) ListCollaborationArtifacts(_ context.Context, scope CollaborationRoomScope) ([]domain.CollaborationArtifact, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return nil, err
	}
	artifacts := make([]domain.CollaborationArtifact, 0, len(room.artifacts))
	for i := len(room.artifacts) - 1; i >= 0; i-- {
		artifacts = append(artifacts, room.artifacts[i])
	}
	return artifacts, nil
}

func (m *Memory) GetCollaborationArtifact(_ context.Context, scope CollaborationRoomScope, id string) (domain.CollaborationArtifact, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return domain.CollaborationArtifact{}, err
	}
	for _, artifact := range room.artifacts {
		if artifact.ID == id {
			return artifact, nil
		}
	}
	return domain.CollaborationArtifact{}, ErrNotFound
}

func (m *Memory) SaveCollaborationArtifact(
	_ context.Context, scope CollaborationRoomScope, clientID string, artifact domain.CollaborationArtifact,
	copyContent func(string) error,
) (domain.CollaborationArtifact, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	room, err := m.collaborationRoom(scope)
	if err != nil {
		return domain.CollaborationArtifact{}, err
	}
	key := memoryCollaborationShareKey{scope.UserID, clientID}
	share, reserved := room.shares[key]
	if reserved {
		if !sameCollaborationShare(share.artifact, artifact) {
			return domain.CollaborationArtifact{}, ErrIdempotencyConflict
		}
		if share.ready {
			return share.artifact, nil
		}
	} else {
		artifact.ID = uuid.NewString()
		artifact.SharedBy = scope.UserID
		artifact.CreatedAt = time.Now().UTC()
		share.artifact = artifact
		if room.shares == nil {
			room.shares = make(map[memoryCollaborationShareKey]memoryCollaborationShare)
		}
		room.shares[key] = share
	}
	if err := copyContent(share.artifact.ID); err != nil {
		return domain.CollaborationArtifact{}, err
	}
	share.ready = true
	room.shares[key] = share
	room.artifacts = append(room.artifacts, share.artifact)
	return share.artifact, nil
}
